"use strict";
// S3 holds immutable revisions. Only the conditional DynamoDB transaction
// publishes one. Account heads have no TTL, so never age out the live prefix.
const { gunzipSync } = require("node:zlib");
const {
  PutItemCommand, QueryCommand, DeleteItemCommand, TransactWriteItemsCommand,
} = require("@aws-sdk/client-dynamodb");

// Studio has 1 GiB RAM and 512 MiB scratch space. Leave room for both SQLite
// copies, journal, compressed bytes and temporary buffers during (de)compression.
const MAX_BYTES = 128000000;
const WEEK = 7 * 86400000;

module.exports = function workspaceBlobs({ db, queue, get, hash }) {
  const Bucket = process.env.UNTL_WORKSPACE_BUCKET;
  const key = (scope, rev) => "ws/" + hash(scope) + "/" + rev.S + ".gz";
  let client;
  function s3(operation, Key, extra) {
    const sdk = require("@aws-sdk/client-s3");
    client ||= new sdk.S3Client({ maxAttempts: 2 });
    return client.send(new sdk[operation]({ Bucket, Key, ...extra }));
  }

  async function read(scope, meta) {
    const size = Number(meta.size.N);
    if (meta.blob.S !== key(scope, meta.rev) || !(size > 0 && size <= MAX_BYTES))
      throw Error("Invalid workspace revision");
    let object;
    try {
      object = await s3("GetObjectCommand", meta.blob.S);
    } catch (e) {
      // A newer writer may already have removed the old object. Without
      // ListBucket permission a missing object can also return AccessDenied.
      if ((await get(scope))?.rev.S !== meta.rev.S)
        throw Object.assign(Error(), { name: "ConcurrentChange" });
      throw e;
    }
    if (object.ContentLength > MAX_BYTES + 1000000) {
      object.Body.destroy();
      throw Error("Oversize workspace object");
    }
    const bytes = gunzipSync(await object.Body.transformToByteArray(), { maxOutputLength: size });
    if (bytes.length !== size) throw Error("Incomplete workspace");
    return bytes;
  }

  // Register BEFORE uploading. A timeout during either write, a missed
  // DeleteObject or a subsequent account purge must not strand private data.
  const job = (scope, rev, at) => ({
    bucket: { S: "workspace" },
    due: { S: String(at).padStart(16, "0") + ":" + rev.S },
    scope: { S: scope }, rev,
  });
  async function remove(Key) {
    try {
      await s3("DeleteObjectCommand", Key);
    } catch (e) {
      console.warn("Workspace cleanup deferred", e.name);
    }
  }
  async function commit(scope, prior, packed, changes) {
    const head = changes[0].Put.Item;
    if (head.blob) {
      // Allow a near-expiry invocation to finish before checking for orphans.
      const at = head.purgeAt
        ? Math.max(Date.now() + 300000, Number(head.purgeAt.N) * 1000)
        : Date.now() + WEEK;
      await db.send(new PutItemCommand({ TableName: queue, Item: job(scope, head.rev, at) }));
      await s3("PutObjectCommand", head.blob.S, { Body: packed });
    }
    try {
      await db.send(new TransactWriteItemsCommand({
        TransactItems: changes,
        ClientRequestToken: head.rev.S.slice(0, 32),
      }));
    } catch (e) {
      // A timeout may be a committed transaction with a lost response. Only
      // discard on definitive cancellation. The timer reconciles unknowns.
      if (head.blob && e.name === "TransactionCanceledException") await remove(head.blob.S);
      throw e;
    }
    if (prior?.blob) await remove(key(scope, prior.rev));
  }

  // Separate queue partition so blob checks cannot crowd out app closeouts.
  async function sweep(context) {
    if (!Bucket) return;
    const { Items } = await db.send(new QueryCommand({
      TableName: queue, ConsistentRead: true, Limit: 32,
      KeyConditionExpression: "#bucket = :bucket AND #due <= :now",
      ExpressionAttributeNames: { "#bucket": "bucket", "#due": "due" },
      ExpressionAttributeValues: {
        ":bucket": { S: "workspace" },
        ":now": { S: String(Date.now()).padStart(16, "0") + ":~" },
      },
    }));
    for (const item of Items || []) {
      if (context?.getRemainingTimeInMillis?.() < 10000) break;
      const { bucket, due, scope, rev } = item;
      const removal = { TableName: queue, Key: { bucket, due } };
      const Key = key(scope.S, rev);
      try {
        if ((await get(scope.S))?.blob?.S === Key) {
          // Still live. Keep a check for deletion even if no one saves again.
          await db.send(new TransactWriteItemsCommand({ TransactItems: [
            { Delete: { ...removal, ConditionExpression: "attribute_exists(due)" } },
            { Put: { TableName: queue, Item: job(scope.S, rev, Date.now() + WEEK) } },
          ] }));
        } else {
          await s3("DeleteObjectCommand", Key);
          await db.send(new DeleteItemCommand(removal));
        }
      } catch (e) {
        console.warn("Workspace cleanup pending", e.name);
      }
    }
  }
  return { MAX_BYTES, key, read, commit, sweep };
};
