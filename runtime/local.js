'use strict';

// Offline only. Neither this file nor its store is included in the Lambda zip.
function memoryStore() {
  const apps = new Map(), grants = new Map(), rates = new Map();
  return {
    create(app) {
      if (apps.has(app.id) || grants.has(app.grant)) return false;
      grants.set(app.grant, app.id);
      apps.set(app.id, app);
      return true;
    },
    resolve(grant) { return grants.get(grant); },
    read(id) { return apps.get(id); },
    close(id, at) {
      const { grant, snapshot, ...app } = apps.get(id);
      app.closedAt ??= at;
      apps.set(id, app);
      return app;
    },
    purge(app) {
      if (app.closedAt === null) throw Error('Live app');
      apps.set(app.id, { ...app, state: '{}' });
    },
    save(app, state, now, finish=false, track=true) {
      const current = apps.get(app.id);
      if (!current || current.grant !== app.grant || current.closedAt !== null ||
          current.deadline <= now || current.version !== app.version) return false;
      apps.set(app.id, { ...current, version: app.version + 1, state,
        ...(track ? { firstSave: current.firstSave ?? now, lastSave: now } : {}) });
      if(finish)this.close(app.id,now);
      return true;
    },
    allowAction(grant, now) {
      const window = Math.floor(now / 10000);
      const last = rates.get(grant);
      const count = last?.window === window ? last.count + 1 : 1;
      rates.set(grant, { window, count });
      return count <= 30;
    },
  };
}

async function main() {
  const { createHandler } = require('./index');
  const handler = createHandler(memoryStore(), Date.now, require('node:path').join(__dirname, '../web/dist'));
  const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  let result;
  if (Array.isArray(input)) {
    result = [];
    for (const event of input) result.push(await handler(event));
  } else if (input && typeof input.server === 'string' && !('op' in input) && !('requestContext' in input)) {
    const { reduce } = require('./sandbox');
    result = await reduce(input.server, input.input ?? {}, input.state ?? {}, input.data ?? {}, input.links ?? []);
  } else {
    result = await handler(input);
  }
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (require.main === module) main().catch(() => {
  process.stdout.write('{"error":"Unable to run the supplied JSON."}\n');
  process.exitCode = 1;
});

module.exports = { memoryStore };
