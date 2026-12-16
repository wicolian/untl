import { execFile } from 'node:child_process';

async function sql(script) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key.startsWith('PG') || ['HOME', 'PATH', 'LD_LIBRARY_PATH'].includes(key),
    ),
  );
  env.PGCLIENTENCODING = 'UTF8';
  return new Promise((resolve, reject) => {
    const fail = () =>
      reject(Error('PostgreSQL query failed. Check psql, connection, view and grants.'));
    const child = execFile(
      'psql',
      ['-X', '-qAtw', '-v', 'ON_ERROR_STOP=1'],
      {
        env,
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, output) => (err ? fail() : resolve(output.trim())),
    );
    child.stdin.on('error', fail);
    child.stdin.end('SET search_path = pg_catalog;\n' + script + '\n');
  });
}

function identifier(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(name)) {
    throw Error('Use simple PostgreSQL identifiers for UNTL_VIEW and UNTL_FIELDS.');
  }
  return '"' + name + '"';
}

export function postgres({ view, fields }) {
  if (view?.split('.').length !== 2) throw Error('Set UNTL_VIEW to schema.view.');
  const relation = view.split('.').map(identifier).join('.');
  const columns = fields.map(identifier).join(', ');
  return {
    fields,
    async read() {
      // A table or an oversized snapshot must never appear to be an empty view.
      const output = await sql(`
        BEGIN READ ONLY;
        SELECT CASE WHEN (SELECT relkind FROM pg_class WHERE oid = '${relation}'::regclass) IN ('v', 'm')
          THEN (SELECT coalesce(json_agg(selected), '[]'::json)
                FROM (SELECT ${columns} FROM ${relation} LIMIT 501) AS selected)
        END;
        COMMIT;`);
      if (!output) throw Error('UNTL_VIEW must be a view or materialized view.');
      try {
        return JSON.parse(output);
      } catch {
        throw Error('PostgreSQL returned invalid JSON.');
      }
    },
    async writeFeedback(item) {
      // Base64 keeps all remote bytes out of SQL syntax and psql meta-commands.
      const encoded = Buffer.from(JSON.stringify(item)).toString('base64');
      await sql(`
        INSERT INTO untl.feedback (delivery_id, payload)
        SELECT body->>'id', body
        FROM (SELECT convert_from(decode('${encoded}', 'base64'), 'UTF8')::jsonb AS body) AS incoming
        ON CONFLICT (delivery_id) DO NOTHING;`);
    },
  };
}
