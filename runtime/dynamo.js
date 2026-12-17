'use strict';

const {
  DynamoDBClient, GetItemCommand, TransactWriteItemsCommand, UpdateItemCommand,
} = require('@aws-sdk/client-dynamodb');

const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');
const key = id => ({ id: { S: id } });
const conditional = error => error.name === 'ConditionalCheckFailedException';

function record(item) {
  return item ? { closedAt: null, ...unmarshall(item) } : null;
}

function dynamo(TableName) {
  // Do not replay a write with an old deadline check after SDK backoff.
  const client = new DynamoDBClient({ maxAttempts: 1 });
  async function get(id) {
    const result = await client.send(new GetItemCommand({ TableName, Key: key(id), ConsistentRead: true }));
    return result.Item;
  }

  return {
    async create(app) {
      const expiry = Math.ceil(app.deadline / 1000);
      // The lookup has no authority by itself. The app must still hold the grant.
      const lookup = marshall({ id: app.grant, appId: app.id, purgeAt: expiry });
      const item = marshall({
        id: app.id, grant: app.grant, deadline: app.deadline, version: 0,
        state: app.state, snapshot: app.snapshot, purgeAt: expiry + 30 * 86400,
      });
      try {
        await client.send(new TransactWriteItemsCommand({
          TransactItems: [lookup, item].map(Item => ({
            Put: { TableName, Item, ConditionExpression: 'attribute_not_exists(id)' },
          })),
        }));
        return true;
      } catch (error) {
        if (error.name === 'TransactionCanceledException' &&
            error.CancellationReasons?.some(reason => reason.Code === 'ConditionalCheckFailed')) return false;
        throw error;
      }
    },

    async resolve(grant) {
      return (await get(grant))?.appId?.S;
    },

    async read(id) {
      return record(await get(id));
    },

    async close(id, at) {
      // A single update picks up any concurrent save that committed first.
      const result = await client.send(new UpdateItemCommand({
        TableName, Key: key(id), ConditionExpression: 'attribute_exists(id)',
        UpdateExpression: 'SET #closed = if_not_exists(#closed, :at) REMOVE #snapshot, #grant',
        ExpressionAttributeNames: { '#closed': 'closedAt', '#snapshot': 'snapshot', '#grant': 'grant' },
        ExpressionAttributeValues: marshall({ ':at': at }), ReturnValues: 'ALL_NEW',
      }));
      return record(result.Attributes);
    },

    async purge(app) {
      // Keep only expiry and revision metadata for retry safety until TTL.
      await client.send(new UpdateItemCommand({
        TableName, Key: key(app.id),
        ConditionExpression: 'attribute_exists(#closed) AND #v=:version AND #deadline=:deadline',
        UpdateExpression: 'SET #state=:empty REMOVE #snapshot, #grant',
        ExpressionAttributeNames: {
          '#closed':'closedAt', '#v':'version', '#deadline':'deadline',
          '#state':'state', '#snapshot':'snapshot', '#grant':'grant',
        },
        ExpressionAttributeValues: marshall({
          ':version': app.version, ':deadline':app.deadline, ':empty':'{}',
        }),
      }));
    },

    async save(app, state, now, finish=false, track=true) {
      const times = track ? ', #first = if_not_exists(#first, :now), #last = :now' : '';
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key(app.id),
          ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed) AND #v = :v',
          UpdateExpression: finish
            ? `SET #state = :state, #v = :next${times}, #closed = :now REMOVE #grant, #snapshot`
            : `SET #state = :state, #v = :next${times}`,
          ExpressionAttributeNames: {
            ...(finish ? {'#snapshot':'snapshot'} : {}),
            ...(track ? {'#first': 'firstSave', '#last': 'lastSave'} : {}),
            '#state': 'state', '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt', '#v': 'version',
          },
          ExpressionAttributeValues: marshall({
            ':grant': app.grant, ':now': now, ':v': app.version,
            ':next': app.version + 1, ':state': state,
          }),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },

    async allowAction(grant, now) {
      const window = Math.floor(now / 10000);
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key('rate:' + grant + ':' + window),
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          UpdateExpression: 'SET purgeAt = :ttl ADD #n :one',
          ExpressionAttributeNames: { '#n': 'attempts' },
          ExpressionAttributeValues: marshall({
            ':limit': 30, ':one': 1, ':ttl': (window + 2) * 10,
          }),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
  };
}

module.exports = { dynamo };
