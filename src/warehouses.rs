//! Database and warehouse list sources, each on its official or most
//! maintained Rust driver: SQL Server (tiberius), Snowflake (SQL API v2 with
//! key-pair JWT), Databricks SQL (Statement Execution API 2.0), ClickHouse
//! (the official `clickhouse` crate over HTTPS), Redshift and MotherDuck
//! (Postgres wire, tokio-postgres) and Trino or Starburst (the Trino HTTP
//! protocol).
//!
//! Every source follows the same rules as MySQL:
//! - the owner or a builder connects; the credential is tested, then sealed
//!   with `connectors::save` and never returned to a page;
//! - the host is resolved, checked against the private and cloud-metadata
//!   block list and pinned, so a second lookup cannot point elsewhere;
//! - TLS is required for every host that is not this machine;
//! - connect scans the schema (tables and columns) and keeps it with the
//!   label; a pull names one table from that scan, never SQL, and the query
//!   is one fixed `SELECT * ... LIMIT 200` with the names quoted;
//! - every read has a statement timeout, a row cap and a byte cap.
use crate::api::{Error, Outcome};
use crate::connectors::{self, CError};
use crate::inbound_extra::{self as extra, Pulled};
use serde_json::{Map, Value, json};
use std::net::SocketAddr;
use std::time::Duration;

/// The sources this module owns, in the Connections page order.
pub const SOURCES: [(&str, &str); 7] = [
    ("sqlserver", "SQL Server"),
    ("snowflake_sql", "Snowflake"),
    ("databricks_sql", "Databricks SQL"),
    ("clickhouse", "ClickHouse"),
    ("redshift", "Redshift"),
    ("motherduck", "MotherDuck"),
    ("trino", "Trino"),
];

const MAX_TABLES: usize = 100;
const MAX_COLUMNS: usize = 80;
const SCAN_ROWS: usize = 4000;
pub const MAX_ROWS: usize = 200;
pub const MAX_BYTES: usize = 1_000_000;
const MAX_TEXT: usize = 4000;
const MAX_SECRET: usize = 400;
const MAX_KEY: usize = 8000;
const CONNECT_SECS: u64 = 10;
pub const STATEMENT_SECS: u64 = 10;
/// A schema scan reads names only, but a big catalog's information schema
/// can be slow: it gets a longer budget than a table read.
pub const SCAN_SECS: u64 = 20;
/// The whole read, connect included, never takes longer than this.
const TOTAL_SECS: u64 = 35;

pub fn is_source(kind: &str) -> bool {
    SOURCES.iter().any(|(id, _)| *id == kind)
}

pub fn kind_of(kind: &str) -> Option<&'static str> {
    SOURCES.iter().find(|(id, _)| *id == kind).map(|(id, _)| *id)
}

pub fn provider_name(kind: &str) -> Option<&'static str> {
    SOURCES.iter().find(|(id, _)| *id == kind).map(|(_, name)| *name)
}

// ---------- test hooks ----------

#[cfg(test)]
static TEST_PG: std::sync::Mutex<Option<(String, u16)>> = std::sync::Mutex::new(None);

/// Tests point the fixed MotherDuck host at a database on this machine.
#[cfg(test)]
pub(crate) fn set_test_pg(target: Option<(&str, u16)>) {
    *TEST_PG.lock().unwrap() = target.map(|(h, p)| (h.to_string(), p));
}

fn fixed_pg_target(host: &str, port: u16) -> (String, u16) {
    #[cfg(test)]
    if let Some(t) = TEST_PG.lock().unwrap().clone() {
        return t;
    }
    (host.to_string(), port)
}

// ---------- schema and results ----------

/// One table found by the schema scan: its schema (or database), its name
/// and up to 80 column names.
#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    pub schema: String,
    pub name: String,
    pub columns: Vec<String>,
}

impl Table {
    pub fn label(&self) -> String {
        format!("{}.{}", self.schema, self.name)
    }
}

/// A name that may be quoted into the fixed query. Quote characters,
/// backslashes, dots, semicolons and control characters are never allowed,
/// so a table with such a name is simply not offered.
fn safe_ident(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.chars().any(|c| c.is_control() || matches!(c, '"' | '`' | '[' | ']' | '\\' | '\'' | ';' | '.'))
}

/// Turn scan rows (schema, table, column) into tables, within the limits.
pub fn tables_from(rows: impl IntoIterator<Item = (String, String, String)>) -> Vec<Table> {
    let mut out: Vec<Table> = Vec::new();
    for (schema, name, column) in rows {
        if !safe_ident(&schema) || !safe_ident(&name) {
            continue;
        }
        if let Some(t) = out.iter_mut().find(|t| t.schema == schema && t.name == name) {
            if t.columns.len() < MAX_COLUMNS {
                t.columns.push(extra::clip(&column, 120));
            }
        } else if out.len() < MAX_TABLES {
            out.push(Table { schema, name, columns: vec![extra::clip(&column, 120)] });
        }
    }
    out
}

pub fn schema_json(tables: &[Table]) -> Value {
    json!(tables
        .iter()
        .map(|t| json!({"table": t.label(), "schema": t.schema, "name": t.name, "columns": t.columns}))
        .collect::<Vec<_>>())
}

/// Find the table a pull names in the schema stored at connect time.
pub fn table_in(schema: &Value, label: &str) -> Option<Table> {
    schema.as_array()?.iter().find_map(|t| {
        let s = t["schema"].as_str()?;
        let n = t["name"].as_str()?;
        (t["table"].as_str() == Some(label) && safe_ident(s) && safe_ident(n)).then(|| Table {
            schema: s.to_string(),
            name: n.to_string(),
            columns: Vec::new(),
        })
    })
}

/// A result read under the row and byte caps.
#[derive(Default)]
pub struct Grid {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    bytes: usize,
}

impl Grid {
    /// Add one row. False once a cap is reached: stop reading.
    fn push(&mut self, row: Vec<Value>) -> bool {
        if self.rows.len() >= MAX_ROWS || self.bytes >= MAX_BYTES {
            return false;
        }
        let size: usize = row.iter().map(|v| v.to_string().len()).sum();
        if self.bytes + size > MAX_BYTES {
            self.bytes = MAX_BYTES;
            return false;
        }
        self.bytes += size;
        self.rows.push(row);
        self.rows.len() < MAX_ROWS
    }
}

/// Column names from a list of `{"name": ...}` objects.
fn names_of(columns: &Value) -> Vec<String> {
    columns.as_array().into_iter().flatten().filter_map(|c| c["name"].as_str().map(str::to_string)).collect()
}

fn text_cell(s: &str) -> Value {
    json!(extra::clip(s, MAX_TEXT))
}

/// Read JSON cells: strings are kept whole (SQL APIs send decimals and big
/// ids as strings, and they stay lossless), other scalars as they are.
fn json_cell(v: &Value) -> Value {
    match v {
        Value::Null => Value::Null,
        Value::String(s) => text_cell(s),
        Value::Bool(_) | Value::Number(_) => v.clone(),
        other => text_cell(&other.to_string()),
    }
}

/// Turn a grid into a pulled list: safe field names, labels and a key.
pub fn pulled(kind: &str, grid: Grid) -> Pulled {
    let (pairs, labels) = extra::column_map(&grid.columns, 39);
    let mut rows = Vec::new();
    for raw in grid.rows {
        let mut row = Map::new();
        for (i, (_, name)) in pairs.iter().enumerate() {
            row.insert(name.clone(), raw.get(i).cloned().unwrap_or(Value::Null));
        }
        rows.push(row);
    }
    let mut fields: Vec<String> = pairs.iter().map(|(_, n)| n.clone()).collect();
    let key = extra::pick_key(&mut fields, &mut rows);
    let name = provider_name(kind).unwrap_or("Database");
    Pulled {
        fields,
        rows,
        key,
        description: format!("{name} rows: up to {MAX_ROWS} rows from one table, read with a fixed query. Read only."),
        labels,
    }
}

// ---------- connection settings ----------

/// A connection as stored (sealed). Secrets never leave the server.
#[derive(Clone, Debug, PartialEq)]
pub enum Conn {
    SqlServer { host: String, port: u16, database: String, user: String, password: String },
    Snowflake { host: String, user: String, private_key: String, warehouse: String, database: String, role: String },
    Databricks { host: String, token: String, warehouse_id: String, catalog: String },
    ClickHouse { url: String, user: String, password: String, database: String },
    Redshift { host: String, port: u16, database: String, user: String, password: String },
    MotherDuck { region: String, token: String, database: String },
    Trino { url: String, user: String, password: String, catalog: String },
}

fn bad(text: &str) -> Error {
    Error::bad_text(text.to_string())
}

fn host_name(raw: &str, what: &str) -> Outcome<String> {
    let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    let label_ok = |l: &str| {
        (1..=63).contains(&l.len())
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    if host.is_empty() || host.len() > 253 || !host.split('.').all(label_ok) {
        return Err(bad(&format!("Enter the {what} host name only, such as db.example.com, with no scheme, port or path.")));
    }
    Ok(host)
}

fn port_of(map: &Map<String, Value>, default: u16) -> Outcome<u16> {
    match map.get("port") {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Number(n)) => n.as_u64().and_then(|p| u16::try_from(p).ok()).filter(|p| *p > 0).ok_or_else(|| bad("Enter a port from 1 to 65535.")),
        Some(Value::String(s)) if s.trim().is_empty() => Ok(default),
        Some(Value::String(s)) => s.trim().parse::<u16>().ok().filter(|p| *p > 0).ok_or_else(|| bad("Enter a port from 1 to 65535.")),
        _ => Err(bad("Enter a port from 1 to 65535.")),
    }
}

/// A plain name (database, user, catalog): no control characters, no quotes.
fn name_field(map: &Map<String, Value>, key: &str) -> Outcome<String> {
    let v = extra::plain_field(map, key, 128)?;
    if !safe_ident(&v) && key != "user" {
        return Err(bad(&format!("Enter the {key} name without quotes, dots or semicolons.")));
    }
    if v.chars().any(|c| matches!(c, '"' | '\'' | '\\' | ';')) {
        return Err(bad(&format!("Enter the {key} name without quotes or semicolons.")));
    }
    Ok(v)
}

fn optional_name(map: &Map<String, Value>, key: &str) -> Outcome<String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(s)) if s.trim().is_empty() => Ok(String::new()),
        _ => name_field(map, key),
    }
}

/// The base address of an HTTP database: https, host and port only. Plain
/// http only for a database on this machine, never on the hosted service.
fn base_url(raw: &str, what: &str) -> Outcome<String> {
    let url = reqwest::Url::parse(raw.trim())
        .map_err(|_| bad(&format!("Enter the {what} address, such as https://db.example.com:8443.")))?;
    let host = url.host_str().unwrap_or("").to_string();
    let local = connectors::loopback_name(&host) && !connectors::hosted_server();
    let scheme_ok = url.scheme() == "https" || (url.scheme() == "http" && local);
    if !scheme_ok
        || host.is_empty()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(bad(&format!(
            "Enter the {what} base address over HTTPS only, such as https://db.example.com:8443, with no user, path or query."
        )));
    }
    let port = url.port_or_known_default().unwrap_or(443);
    Ok(format!("{}://{}:{port}", url.scheme(), url.host_str().unwrap_or("")))
}

/// The fields each source takes at connect time.
fn allowed(kind: &str) -> &'static [&'static str] {
    match kind {
        "sqlserver" | "redshift" => &["host", "port", "database", "user", "password"],
        "snowflake_sql" => &["account", "user", "private_key", "warehouse", "database", "role"],
        "databricks_sql" => &["host", "token", "warehouse_id", "catalog"],
        "clickhouse" => &["url", "user", "password", "database"],
        "motherduck" => &["token", "region", "database"],
        "trino" => &["url", "user", "password", "catalog"],
        _ => &[],
    }
}

impl Conn {
    /// Read and validate a connect body, or a stored body when refreshing.
    pub fn parse(kind: &str, body: &Value) -> Outcome<Conn> {
        let map = extra::obj(body, allowed(kind))?;
        Ok(match kind {
            "sqlserver" => Conn::SqlServer {
                host: host_name(&extra::plain_field(map, "host", 253)?, "SQL Server")?,
                port: port_of(map, 1433)?,
                database: name_field(map, "database")?,
                user: name_field(map, "user")?,
                password: extra::secret(map, "password", MAX_SECRET)?,
            },
            "redshift" => Conn::Redshift {
                host: host_name(&extra::plain_field(map, "host", 253)?, "Redshift")?,
                port: port_of(map, 5439)?,
                database: name_field(map, "database")?,
                user: name_field(map, "user")?,
                password: extra::secret(map, "password", MAX_SECRET)?,
            },
            "snowflake_sql" => {
                let account = extra::plain_field(map, "account", 253)?;
                let base = crate::connect::base(&account, "snowflake")?;
                let host = base.trim_start_matches("https://").to_string();
                let private_key = map
                    .get("private_key")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|k| !k.is_empty() && k.len() <= MAX_KEY)
                    .ok_or_else(|| bad("Paste the private key (PEM, BEGIN PRIVATE KEY)."))?
                    .to_string();
                if private_key.contains("ENCRYPTED") || extra::pem_der(&private_key).is_none() {
                    return Err(bad("Paste an unencrypted PKCS#8 private key that starts with -----BEGIN PRIVATE KEY-----."));
                }
                Conn::Snowflake {
                    host,
                    user: name_field(map, "user")?,
                    private_key,
                    warehouse: name_field(map, "warehouse")?,
                    database: name_field(map, "database")?,
                    role: optional_name(map, "role")?,
                }
            }
            "databricks_sql" => {
                let host = extra::plain_field(map, "host", 253)?;
                let base = crate::connect::base(&host, "genie")?;
                let warehouse_id = extra::plain_field(map, "warehouse_id", 64)?;
                if !warehouse_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return Err(bad("Enter the SQL warehouse id from its Connection details (letters and digits)."));
                }
                Conn::Databricks {
                    host: base.trim_start_matches("https://").to_string(),
                    token: extra::secret(map, "token", MAX_SECRET)?,
                    warehouse_id,
                    catalog: name_field(map, "catalog")?,
                }
            }
            "clickhouse" => Conn::ClickHouse {
                url: base_url(&extra::plain_field(map, "url", 300)?, "ClickHouse")?,
                user: name_field(map, "user")?,
                password: extra::secret(map, "password", MAX_SECRET)?,
                database: name_field(map, "database")?,
            },
            "motherduck" => {
                let region = extra::plain_field(map, "region", 40)?.to_ascii_lowercase();
                if !region.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') || region.starts_with('-') {
                    return Err(bad("Enter the MotherDuck region, such as us-east-1-aws."));
                }
                Conn::MotherDuck {
                    region,
                    token: extra::secret(map, "token", MAX_KEY)?,
                    database: name_field(map, "database")?,
                }
            }
            "trino" => Conn::Trino {
                url: base_url(&extra::plain_field(map, "url", 300)?, "Trino")?,
                user: name_field(map, "user")?,
                password: match map.get("password") {
                    None | Some(Value::Null) => String::new(),
                    Some(Value::String(s)) if s.is_empty() => String::new(),
                    _ => extra::secret(map, "password", MAX_SECRET)?,
                },
                catalog: name_field(map, "catalog")?,
            },
            _ => return Err(Error::missing()),
        })
    }

    /// The body to seal. It holds the secret: never send it to a page.
    pub fn body(&self) -> Value {
        match self {
            Conn::SqlServer { host, port, database, user, password }
            | Conn::Redshift { host, port, database, user, password } => {
                json!({"host": host, "port": port, "database": database, "user": user, "password": password})
            }
            Conn::Snowflake { host, user, private_key, warehouse, database, role } => {
                json!({"account": host, "user": user, "private_key": private_key, "warehouse": warehouse, "database": database, "role": role})
            }
            Conn::Databricks { host, token, warehouse_id, catalog } => {
                json!({"host": host, "token": token, "warehouse_id": warehouse_id, "catalog": catalog})
            }
            Conn::ClickHouse { url, user, password, database } => {
                json!({"url": url, "user": user, "password": password, "database": database})
            }
            Conn::MotherDuck { region, token, database } => json!({"region": region, "token": token, "database": database}),
            Conn::Trino { url, user, password, catalog } => {
                json!({"url": url, "user": user, "password": password, "catalog": catalog})
            }
        }
    }

    /// Host and database only: never a user, password, key or token.
    pub fn label(&self) -> String {
        match self {
            Conn::SqlServer { host, port, database, .. } | Conn::Redshift { host, port, database, .. } => {
                format!("{host}:{port}/{database}")
            }
            Conn::Snowflake { host, database, .. } => format!("{host}/{database}"),
            Conn::Databricks { host, catalog, .. } => format!("{host}/{catalog}"),
            Conn::ClickHouse { url, database, .. } => {
                format!("{}/{database}", url.split("://").nth(1).unwrap_or(url))
            }
            Conn::MotherDuck { region, database, .. } => format!("pg.{region}.motherduck.com/{database}"),
            Conn::Trino { url, catalog, .. } => format!("{}/{catalog}", url.split("://").nth(1).unwrap_or(url)),
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            Conn::SqlServer { .. } => "sqlserver",
            Conn::Snowflake { .. } => "snowflake_sql",
            Conn::Databricks { .. } => "databricks_sql",
            Conn::ClickHouse { .. } => "clickhouse",
            Conn::Redshift { .. } => "redshift",
            Conn::MotherDuck { .. } => "motherduck",
            Conn::Trino { .. } => "trino",
        }
    }

    fn name(&self) -> &'static str {
        provider_name(self.kind()).unwrap_or("The database")
    }

    /// Scan tables and columns (never rows).
    pub async fn scan(&self) -> Result<Vec<Table>, CError> {
        let work = async {
            match self {
                Conn::SqlServer { .. } => mssql_scan(self).await,
                Conn::Snowflake { .. } => snowflake_scan(self).await,
                Conn::Databricks { .. } => databricks_scan(self).await,
                Conn::ClickHouse { .. } => clickhouse_scan(self).await,
                Conn::Redshift { .. } | Conn::MotherDuck { .. } => pg_scan(self).await,
                Conn::Trino { .. } => trino_scan(self).await,
            }
        };
        let tables = tokio::time::timeout(Duration::from_secs(TOTAL_SECS), work)
            .await
            .map_err(|_| CError::Refused(timeout_text(self.name())))??;
        if tables.is_empty() {
            return Err(CError::Refused(format!(
                "{} connected, but the user can read no tables. Grant read access to at least one table.",
                self.name()
            )));
        }
        Ok(tables)
    }

    /// Read up to 200 rows of one scanned table with the fixed query.
    pub async fn read(&self, table: &Table) -> Result<Grid, CError> {
        if !safe_ident(&table.schema) || !safe_ident(&table.name) {
            return Err(CError::Refused("Pick a table from the list.".into()));
        }
        let work = async {
            match self {
                Conn::SqlServer { .. } => mssql_read(self, table).await,
                Conn::Snowflake { .. } => snowflake_read(self, table).await,
                Conn::Databricks { .. } => databricks_read(self, table).await,
                Conn::ClickHouse { .. } => clickhouse_read(self, table).await,
                Conn::Redshift { .. } | Conn::MotherDuck { .. } => pg_read(self, table).await,
                Conn::Trino { .. } => trino_read(self, table).await,
            }
        };
        tokio::time::timeout(Duration::from_secs(TOTAL_SECS), work)
            .await
            .map_err(|_| CError::Refused(timeout_text(self.name())))?
    }
}

/// The statement timeout: 10 seconds for a table read, 20 for a scan.
fn budget(scan: bool) -> u64 {
    if scan { SCAN_SECS } else { STATEMENT_SECS }
}

fn timeout_text(name: &str) -> String {
    format!("{name} did not answer in time. Check the host, or pick a smaller table.")
}

fn connect_failed(name: &str) -> String {
    format!("Could not connect to {name}. Check the host, port, user and password, and that it accepts TLS connections from this server.")
}

fn read_failed(name: &str) -> String {
    format!("{name} could not read that table. Check that it still exists and that the user can read it.")
}

fn scan_failed(name: &str) -> String {
    format!("{name} connected but could not list its tables. Check the user's read permission.")
}

/// Resolve, check and pin a host. Private addresses are allowed only for a
/// database on this machine, and never on the hosted service.
async fn pin(name: &str, host: &str, port: u16) -> Result<(SocketAddr, bool), CError> {
    let internal = connectors::loopback_name(host) && !connectors::hosted_server();
    let addr = connectors::checked_addr(name, host, port, internal).await?;
    Ok((addr, internal))
}

// ---------- fixed queries ----------

const INFO_SCAN: &str = "SELECT table_schema, table_name, column_name FROM information_schema.columns \
     WHERE table_schema NOT IN ('information_schema', 'INFORMATION_SCHEMA', 'pg_catalog', 'pg_internal', 'sys') \
     ORDER BY table_schema, table_name, ordinal_position";

fn quote_double(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn quote_back(s: &str) -> String {
    format!("`{}`", s.replace('`', "``"))
}

fn quote_bracket(s: &str) -> String {
    format!("[{}]", s.replace(']', "]]"))
}

/// The one read query for a table, per dialect. Names come from the scan,
/// are checked by `safe_ident` and are quoted; nothing comes from a request.
pub fn read_sql(kind: &str, t: &Table) -> String {
    match kind {
        "sqlserver" => format!("SELECT TOP ({MAX_ROWS}) * FROM {}.{}", quote_bracket(&t.schema), quote_bracket(&t.name)),
        "databricks_sql" | "clickhouse" => {
            format!("SELECT * FROM {}.{} LIMIT {MAX_ROWS}", quote_back(&t.schema), quote_back(&t.name))
        }
        _ => format!("SELECT * FROM {}.{} LIMIT {MAX_ROWS}", quote_double(&t.schema), quote_double(&t.name)),
    }
}

fn scan_rows(rows: &[Vec<Value>]) -> Vec<Table> {
    let text = |v: Option<&Value>| match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    };
    tables_from(rows.iter().map(|r| (text(r.first()), text(r.get(1)), text(r.get(2)))))
}

// ---------- SQL Server (tiberius) ----------

type MsClient = tiberius::Client<tokio_util::compat::Compat<tokio::net::TcpStream>>;

async fn mssql_client(conn: &Conn) -> Result<MsClient, CError> {
    use tokio_util::compat::TokioAsyncWriteCompatExt;
    let Conn::SqlServer { host, port, database, user, password } = conn else {
        return Err(CError::Unreachable);
    };
    let (addr, internal) = pin("SQL Server", host, *port).await?;
    let mut config = tiberius::Config::new();
    config.host(host);
    config.port(*port);
    config.database(database);
    config.application_name("Untl");
    config.authentication(tiberius::AuthMethod::sql_server(user, password));
    // TLS for the whole session on every host that is not this machine; the
    // certificate is checked against the system roots and the host name.
    config.encryption(if internal { tiberius::EncryptionLevel::NotSupported } else { tiberius::EncryptionLevel::Required });
    config.command_timeout(Some(Duration::from_secs(STATEMENT_SECS)));
    let work = async {
        let tcp = tokio::net::TcpStream::connect(addr).await.map_err(|_| CError::Refused(connect_failed("SQL Server")))?;
        let _ = tcp.set_nodelay(true);
        match tiberius::Client::connect(config, tcp.compat_write()).await {
            Ok(client) => Ok(client),
            Err(tiberius::error::Error::Routing { .. }) => Err(CError::Refused(
                "SQL Server asked to move the connection to another server. Use the server's own host name, or the Proxy connection policy.".into(),
            )),
            Err(_) => Err(CError::Refused(connect_failed("SQL Server"))),
        }
    };
    tokio::time::timeout(Duration::from_secs(CONNECT_SECS), work)
        .await
        .map_err(|_| CError::Refused(timeout_text("SQL Server")))?
}

fn mssql_cell(data: &tiberius::ColumnData<'static>) -> Value {
    use tiberius::ColumnData as D;
    use tiberius::FromSql;
    match data {
        D::U8(v) => v.map_or(Value::Null, |n| json!(n)),
        D::I16(v) => v.map_or(Value::Null, |n| json!(n)),
        D::I32(v) => v.map_or(Value::Null, |n| json!(n)),
        D::I64(v) => v.map_or(Value::Null, |n| json!(n)),
        D::F32(v) => v.filter(|f| f.is_finite()).map_or(Value::Null, |n| json!(n)),
        D::F64(v) => v.filter(|f| f.is_finite()).map_or(Value::Null, |n| json!(n)),
        D::Bit(v) => v.map_or(Value::Null, |b| json!(b)),
        D::String(v) => v.as_deref().map_or(Value::Null, text_cell),
        D::Guid(v) => v.map_or(Value::Null, |g| json!(g.to_string())),
        D::Binary(v) => v.as_ref().map_or(Value::Null, |b| json!(format!("{} bytes", b.len()))),
        D::Numeric(v) => v.map_or(Value::Null, |n| json!(n.to_string())),
        D::Xml(v) => v.as_ref().map_or(Value::Null, |x| text_cell(&x.to_string())),
        D::DateTimeOffset(_) => chrono::DateTime::<chrono::FixedOffset>::from_sql(data)
            .ok()
            .flatten()
            .map_or(Value::Null, |d| json!(d.to_rfc3339())),
        D::Date(_) => chrono::NaiveDate::from_sql(data).ok().flatten().map_or(Value::Null, |d| json!(d.to_string())),
        D::Time(_) => chrono::NaiveTime::from_sql(data).ok().flatten().map_or(Value::Null, |d| json!(d.to_string())),
        D::DateTime(_) | D::SmallDateTime(_) | D::DateTime2(_) => chrono::NaiveDateTime::from_sql(data)
            .ok()
            .flatten()
            .map_or(Value::Null, |d| json!(d.format("%Y-%m-%dT%H:%M:%S").to_string())),
    }
}

async fn mssql_grid(client: &mut MsClient, sql: &str, failed: &str) -> Result<Grid, CError> {
    use futures_util::StreamExt;
    let stream = client.simple_query(sql).await.map_err(|_| CError::Refused(failed.to_string()))?;
    let mut rows = stream.into_row_stream();
    let mut grid = Grid::default();
    while let Some(row) = rows.next().await {
        let row = row.map_err(|_| CError::Refused(failed.to_string()))?;
        if grid.columns.is_empty() {
            grid.columns = row.columns().iter().map(|c| c.name().to_string()).collect();
        }
        if !grid.push_scan(row.cells().map(|(_, d)| mssql_cell(d)).collect()) {
            break;
        }
    }
    Ok(grid)
}

impl Grid {
    /// Scan rows are names only; they have their own, larger row budget.
    fn push_scan(&mut self, row: Vec<Value>) -> bool {
        if self.rows.len() >= SCAN_ROWS {
            return false;
        }
        self.rows.push(row);
        true
    }
}

async fn mssql_scan(conn: &Conn) -> Result<Vec<Table>, CError> {
    let mut client = mssql_client(conn).await?;
    let sql = format!(
        "SELECT TOP ({SCAN_ROWS}) TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS \
         WHERE TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA') ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION"
    );
    let grid = mssql_grid(&mut client, &sql, &scan_failed("SQL Server")).await?;
    let _ = client.close().await;
    Ok(scan_rows(&grid.rows))
}

async fn mssql_read(conn: &Conn, table: &Table) -> Result<Grid, CError> {
    use futures_util::StreamExt;
    let mut client = mssql_client(conn).await?;
    let failed = read_failed("SQL Server");
    // A lock wait never holds the read open; the fixed SELECT runs inside a
    // transaction that is always rolled back.
    client
        .simple_query("SET LOCK_TIMEOUT 5000; SET TRANSACTION ISOLATION LEVEL READ COMMITTED; BEGIN TRANSACTION")
        .await
        .map_err(|_| CError::Refused(failed.clone()))?
        .into_results()
        .await
        .map_err(|_| CError::Refused(failed.clone()))?;
    let stream = client.simple_query(read_sql("sqlserver", table)).await.map_err(|_| CError::Refused(failed.clone()))?;
    let mut rows = stream.into_row_stream();
    let mut grid = Grid::default();
    while let Some(row) = rows.next().await {
        let row = row.map_err(|_| CError::Refused(failed.clone()))?;
        if grid.columns.is_empty() {
            grid.columns = row.columns().iter().map(|c| c.name().to_string()).collect();
        }
        if !grid.push(row.cells().map(|(_, d)| mssql_cell(d)).collect()) {
            break;
        }
    }
    drop(rows);
    // Never reused after a capped read: closing ends the transaction.
    let _ = client.close().await;
    Ok(grid)
}

// ---------- Postgres wire: Redshift and MotherDuck ----------

/// The Postgres-wire settings for Redshift or MotherDuck. TLS is required
/// for every host that is not this machine: both services always offer it,
/// and only a test database on this machine may speak plain text.
fn pg_settings(conn: &Conn) -> Result<(&'static str, tokio_postgres::Config, bool), CError> {
    let (name, host, port, database, user, password) = match conn {
        Conn::Redshift { host, port, database, user, password } => {
            ("Redshift", host.clone(), *port, database.clone(), user.clone(), password.clone())
        }
        Conn::MotherDuck { region, token, database } => {
            let (h, p) = fixed_pg_target(&format!("pg.{region}.motherduck.com"), 5432);
            ("MotherDuck", h, p, database.clone(), "postgres".to_string(), token.clone())
        }
        _ => return Err(CError::Unreachable),
    };
    let mut config = tokio_postgres::Config::new();
    config
        .host(&host)
        .port(port)
        .dbname(&database)
        .user(&user)
        .password(password.as_bytes())
        .application_name("Untl");
    let local = connectors::loopback_name(&host) && !connectors::hosted_server();
    config.ssl_mode(if local { tokio_postgres::config::SslMode::Prefer } else { tokio_postgres::config::SslMode::Require });
    Ok((name, config, local))
}

/// The connect is bounded by a tokio timeout, as for Postgres: the driver's
/// own `connect_timeout` makes connections fail on macOS.
async fn pg_client(conn: &Conn) -> Result<tokio_postgres::Client, CError> {
    let (name, mut config, local) = pg_settings(conn)?;
    let work = async {
        connectors::pg_pin(&mut config, local).await?;
        let tls = connectors::make_tls()?;
        let (client, connection) = config.connect(tls).await.map_err(|_| CError::Refused(connect_failed(name)))?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        Ok::<_, CError>(client)
    };
    tokio::time::timeout(Duration::from_secs(CONNECT_SECS), work)
        .await
        .map_err(|_| CError::Refused(timeout_text(name)))?
}

async fn pg_grid(client: &tokio_postgres::Client, sql: &str, failed: &str, scan: bool) -> Result<Grid, CError> {
    use tokio_postgres::SimpleQueryMessage as M;
    let messages = client.simple_query(sql).await.map_err(|_| CError::Refused(failed.to_string()))?;
    let mut grid = Grid::default();
    for m in messages {
        if let M::Row(row) = m {
            if grid.columns.is_empty() {
                grid.columns = row.columns().iter().map(|c| c.name().to_string()).collect();
            }
            let cells: Vec<Value> = (0..row.len()).map(|i| row.get(i).map_or(Value::Null, text_cell)).collect();
            let more = if scan { grid.push_scan(cells) } else { grid.push(cells) };
            if !more {
                break;
            }
        }
    }
    Ok(grid)
}

async fn pg_scan(conn: &Conn) -> Result<Vec<Table>, CError> {
    let client = pg_client(conn).await?;
    let failed = scan_failed(conn.name());
    let sql = match conn {
        // MotherDuck lists every attached database: keep the chosen one.
        Conn::MotherDuck { .. } => format!(
            "SELECT table_schema, table_name, column_name FROM information_schema.columns \
             WHERE table_catalog = current_database() AND table_schema NOT IN ('information_schema', 'pg_catalog') \
             ORDER BY table_schema, table_name, ordinal_position LIMIT {SCAN_ROWS}"
        ),
        _ => format!("{INFO_SCAN} LIMIT {SCAN_ROWS}"),
    };
    let grid = pg_grid(&client, &sql, &failed, true).await?;
    Ok(scan_rows(&grid.rows))
}

async fn pg_read(conn: &Conn, table: &Table) -> Result<Grid, CError> {
    let client = pg_client(conn).await?;
    let failed = read_failed(conn.name());
    if let Conn::Redshift { .. } = conn {
        // A read-only transaction with a statement timeout, as for Postgres.
        client
            .batch_execute(&format!("BEGIN READ ONLY; SET statement_timeout TO {}", STATEMENT_SECS * 1000))
            .await
            .map_err(|_| CError::Refused("Redshift refused a read-only transaction.".into()))?;
    }
    // MotherDuck's Postgres endpoint takes no SET or transaction settings:
    // the read is bounded by the client timeout and the fixed LIMIT, and the
    // setup asks for a read-scaling (read-only) token.
    let sql = read_sql(conn.kind(), table);
    let grid = tokio::time::timeout(Duration::from_secs(STATEMENT_SECS + 2), pg_grid(&client, &sql, &failed, false))
        .await
        .map_err(|_| CError::Refused(timeout_text(conn.name())))??;
    if let Conn::Redshift { .. } = conn {
        let _ = client.batch_execute("ROLLBACK").await;
    }
    Ok(grid)
}

// ---------- HTTP warehouses: shared ----------

/// One pinned HTTPS client for `url`'s host. Redirects are refused, no
/// proxy is used, and the address is the one that was checked.
async fn pinned_client(name: &str, url: &str) -> Result<(reqwest::Client, reqwest::Url), CError> {
    let parsed = reqwest::Url::parse(url).map_err(|_| CError::Unreachable)?;
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let (addr, internal) = pin(name, &host, port).await?;
    if !internal && parsed.scheme() != "https" {
        return Err(CError::Refused(format!("{name} is reached over HTTPS only.")));
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_SECS))
        .timeout(Duration::from_secs(SCAN_SECS + 5))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .resolve(&host, addr)
        .build()
        .map_err(|_| CError::Unreachable)?;
    Ok((client, parsed))
}

/// Send one request and read a JSON answer under the byte cap. Never shows
/// the provider's own error text, the address or the credential.
async fn http_json(name: &str, request: reqwest::RequestBuilder) -> Result<(u16, Value), CError> {
    let mut response = request.send().await.map_err(|e| {
        if e.is_timeout() { CError::Refused(timeout_text(name)) } else { CError::Unreachable }
    })?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CError::Unreachable)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > 4 * MAX_BYTES {
            return Err(CError::Refused(format!("{name} sent more than Untl reads at once. Pick a smaller table.")));
        }
    }
    match status {
        200..=299 => {}
        300..=399 => return Err(CError::Refused(format!("{name} answered with a redirect, which Untl does not follow."))),
        401 | 403 => return Err(CError::Refused(format!("{name} did not accept the credential. Check it and the user's access."))),
        429 | 503 => return Err(CError::Refused(format!("{name} is busy or limiting requests. Try again in a minute."))),
        _ => {}
    }
    let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Ok((status, value))
}

// ---------- Snowflake (SQL API v2, key-pair JWT) ----------

/// The account part of the JWT issuer: the first label of the account host,
/// upper case (the account locator, or org-account with a dash).
fn snowflake_account(host: &str) -> String {
    host.split('.').next().unwrap_or("").to_ascii_uppercase()
}

/// A key-pair JWT for the SQL API: RS256, issuer ACCOUNT.USER.SHA256:<fp>,
/// subject ACCOUNT.USER, valid for 59 minutes.
pub fn snowflake_jwt(host: &str, user: &str, private_key: &str, now: i64) -> Result<String, CError> {
    use aws_lc_rs::encoding::AsDer;
    use aws_lc_rs::signature::KeyPair;
    let refused = || CError::Refused("Snowflake could not use the private key. Paste an unencrypted PKCS#8 RSA key.".into());
    let der = extra::pem_der(private_key).ok_or_else(refused)?;
    let key = aws_lc_rs::signature::RsaKeyPair::from_pkcs8(&der).map_err(|_| refused())?;
    let public: aws_lc_rs::encoding::PublicKeyX509Der = key.public_key().as_der().map_err(|_| refused())?;
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, public.as_ref());
    let fingerprint = connectors::b64(digest.as_ref());
    let qualified = format!("{}.{}", snowflake_account(host), user.to_ascii_uppercase());
    let header = extra::b64url(br#"{"alg":"RS256","typ":"JWT"}"#);
    let claims = json!({"iss": format!("{qualified}.SHA256:{fingerprint}"), "sub": qualified, "iat": now, "exp": now + 59 * 60});
    let unsigned = format!("{header}.{}", extra::b64url(claims.to_string().as_bytes()));
    let rng = aws_lc_rs::rand::SystemRandom::new();
    let mut sig = vec![0u8; key.public_modulus_len()];
    key.sign(&aws_lc_rs::signature::RSA_PKCS1_SHA256, &rng, unsigned.as_bytes(), &mut sig).map_err(|_| refused())?;
    Ok(format!("{unsigned}.{}", extra::b64url(&sig)))
}

async fn snowflake_statement(conn: &Conn, sql: &str, scan: bool) -> Result<Grid, CError> {
    let Conn::Snowflake { host, user, private_key, warehouse, database, role } = conn else {
        return Err(CError::Unreachable);
    };
    let jwt = snowflake_jwt(host, user, private_key, chrono::Utc::now().timestamp())?;
    let (url, _) = extra::endpoint(&format!("https://{host}/api/v2/statements"));
    let (client, parsed) = pinned_client("Snowflake", &url).await?;
    let mut body = json!({
        "statement": sql,
        "timeout": budget(scan),
        "warehouse": warehouse,
        "database": database,
        "parameters": {"MULTI_STATEMENT_COUNT": "1", "QUERY_TAG": "untl-read"},
    });
    if !role.is_empty() {
        body["role"] = json!(role);
    }
    let auth = |b: reqwest::RequestBuilder| {
        b.bearer_auth(&jwt)
            .header("X-Snowflake-Authorization-Token-Type", "KEYPAIR_JWT")
            .header("accept", "application/json")
    };
    let failed = if scan { scan_failed("Snowflake") } else { read_failed("Snowflake") };
    let (mut status, mut reply) = http_json("Snowflake", auth(client.post(parsed.clone())).json(&body)).await?;
    // 202: still running. Poll its own handle on the same pinned host.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(budget(scan) + 2);
    while status == 202 {
        let handle = reply["statementHandle"].as_str().filter(|h| h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).unwrap_or("").to_string();
        if handle.is_empty() {
            return Err(CError::Refused(failed));
        }
        let mut poll = parsed.clone();
        poll.set_path(&format!("/api/v2/statements/{handle}"));
        if tokio::time::Instant::now() > deadline {
            let mut cancel = poll.clone();
            cancel.set_path(&format!("/api/v2/statements/{handle}/cancel"));
            let _ = auth(client.post(cancel)).send().await;
            return Err(CError::Refused(timeout_text("Snowflake")));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        (status, reply) = http_json("Snowflake", auth(client.get(poll))).await?;
    }
    if status != 200 {
        return Err(CError::Refused(failed));
    }
    let mut grid = Grid { columns: names_of(&reply["resultSetMetaData"]["rowType"]), ..Grid::default() };
    // Only the first partition is read: it always holds the first rows.
    for row in reply["data"].as_array().into_iter().flatten() {
        let cells: Vec<Value> = row.as_array().into_iter().flatten().map(json_cell).collect();
        let more = if scan { grid.push_scan(cells) } else { grid.push(cells) };
        if !more {
            break;
        }
    }
    Ok(grid)
}

async fn snowflake_scan(conn: &Conn) -> Result<Vec<Table>, CError> {
    let grid = snowflake_statement(conn, &format!("{INFO_SCAN} LIMIT {SCAN_ROWS}"), true).await?;
    Ok(scan_rows(&grid.rows))
}

async fn snowflake_read(conn: &Conn, table: &Table) -> Result<Grid, CError> {
    snowflake_statement(conn, &read_sql("snowflake_sql", table), false).await
}

// ---------- Databricks SQL (Statement Execution API 2.0) ----------

async fn databricks_statement(conn: &Conn, sql: &str, scan: bool) -> Result<Grid, CError> {
    let Conn::Databricks { host, token, warehouse_id, catalog } = conn else {
        return Err(CError::Unreachable);
    };
    let (url, _) = extra::endpoint(&format!("https://{host}/api/2.0/sql/statements"));
    let (client, parsed) = pinned_client("Databricks SQL", &url).await?;
    let body = json!({
        "statement": sql,
        "warehouse_id": warehouse_id,
        "catalog": catalog,
        "wait_timeout": format!("{}s", budget(scan)),
        "on_wait_timeout": "CANCEL",
        "disposition": "INLINE",
        "format": "JSON_ARRAY",
        "row_limit": if scan { SCAN_ROWS } else { MAX_ROWS },
        "byte_limit": MAX_BYTES,
    });
    let (status, reply) =
        http_json("Databricks SQL", client.post(parsed).bearer_auth(token).header("accept", "application/json").json(&body)).await?;
    let failed = if scan { scan_failed("Databricks SQL") } else { read_failed("Databricks SQL") };
    if status != 200 {
        return Err(CError::Refused(failed));
    }
    match reply["status"]["state"].as_str() {
        Some("SUCCEEDED") => {}
        Some("CANCELED") | Some("PENDING") | Some("RUNNING") => return Err(CError::Refused(timeout_text("Databricks SQL"))),
        _ => return Err(CError::Refused(failed)),
    }
    let mut grid = Grid { columns: names_of(&reply["manifest"]["schema"]["columns"]), ..Grid::default() };
    for row in reply["result"]["data_array"].as_array().into_iter().flatten() {
        let cells: Vec<Value> = row.as_array().into_iter().flatten().map(json_cell).collect();
        let more = if scan { grid.push_scan(cells) } else { grid.push(cells) };
        if !more {
            break;
        }
    }
    Ok(grid)
}

async fn databricks_scan(conn: &Conn) -> Result<Vec<Table>, CError> {
    let grid = databricks_statement(conn, &format!("{INFO_SCAN} LIMIT {SCAN_ROWS}"), true).await?;
    Ok(scan_rows(&grid.rows))
}

async fn databricks_read(conn: &Conn, table: &Table) -> Result<Grid, CError> {
    databricks_statement(conn, &read_sql("databricks_sql", table), false).await
}

// ---------- ClickHouse (official crate over HTTPS) ----------

/// The official client on a hyper client whose resolver gives only the
/// checked address, with rustls (aws-lc-rs) and the system roots.
async fn clickhouse_client(conn: &Conn) -> Result<clickhouse::Client, CError> {
    let Conn::ClickHouse { url, user, password, database } = conn else {
        return Err(CError::Unreachable);
    };
    let parsed = reqwest::Url::parse(url).map_err(|_| CError::Unreachable)?;
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
    let port = parsed.port_or_known_default().unwrap_or(8443);
    let (addr, internal) = pin("ClickHouse", &host, port).await?;
    if !internal && parsed.scheme() != "https" {
        return Err(CError::Refused("ClickHouse is reached over HTTPS only.".into()));
    }
    let resolver = tower::service_fn(move |_name: hyper_util::client::legacy::connect::dns::Name| async move {
        Ok::<_, std::io::Error>(std::iter::once(addr))
    });
    let mut http = hyper_util::client::legacy::connect::HttpConnector::new_with_resolver(resolver);
    http.enforce_http(false);
    http.set_connect_timeout(Some(Duration::from_secs(CONNECT_SECS)));
    let roots = hyper_rustls::HttpsConnectorBuilder::new()
        .with_provider_and_native_roots(rustls::crypto::aws_lc_rs::default_provider())
        .map_err(|_| CError::Refused("TLS could not be set up for this connection.".into()))?;
    let https = if internal { roots.https_or_http() } else { roots.https_only() }.enable_http1().wrap_connector(http);
    let hyper = hyper_util::client::legacy::Client::builder(hyper_util::rt::TokioExecutor::new())
        .pool_idle_timeout(Duration::from_secs(2))
        .build(https);
    Ok(clickhouse::Client::with_http_client(hyper)
        .with_url(url.clone())
        .with_user(user.clone())
        .with_password(password.clone())
        .with_database(database.clone())
        // A read-only session (writes and DDL refused, settings allowed),
        // a statement timeout, and row and byte caps that stop the read.
        .with_setting("readonly", "2")
        .with_setting("max_execution_time", STATEMENT_SECS.to_string())
        .with_setting("max_result_bytes", MAX_BYTES.to_string())
        .with_setting("result_overflow_mode", "break"))
}

async fn clickhouse_grid(query: clickhouse::query::Query, failed: &str, scan: bool) -> Result<Grid, CError> {
    let mut cursor = query.fetch_bytes("JSONCompactEachRowWithNames").map_err(|_| CError::Refused(failed.to_string()))?;
    let mut buffer: Vec<u8> = Vec::new();
    let mut grid = Grid::default();
    let mut header = true;
    let mut done = false;
    let mut total = 0usize;
    while !done {
        let Some(chunk) = cursor.next().await.map_err(|_| CError::Refused(failed.to_string()))? else {
            break;
        };
        total += chunk.len();
        buffer.extend_from_slice(&chunk);
        while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            let Ok(Value::Array(items)) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if header {
                grid.columns = items.iter().map(|v| v.as_str().unwrap_or("").to_string()).collect();
                header = false;
                continue;
            }
            let cells: Vec<Value> = items.iter().map(json_cell).collect();
            let more = if scan { grid.push_scan(cells) } else { grid.push(cells) };
            if !more {
                done = true;
                break;
            }
        }
        if total > 4 * MAX_BYTES {
            break;
        }
    }
    Ok(grid)
}

async fn clickhouse_scan(conn: &Conn) -> Result<Vec<Table>, CError> {
    let client = clickhouse_client(conn).await?.with_setting("max_execution_time", SCAN_SECS.to_string());
    let query = client
        .query(
            "SELECT database, table, name FROM system.columns \
             WHERE database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA') \
             ORDER BY database, table, position LIMIT ?",
        )
        .bind(SCAN_ROWS as u64);
    let grid = clickhouse_grid(query, &scan_failed("ClickHouse"), true).await.map_err(|e| match e {
        CError::Refused(_) => CError::Refused(connect_failed("ClickHouse")),
        other => other,
    })?;
    Ok(scan_rows(&grid.rows))
}

async fn clickhouse_read(conn: &Conn, table: &Table) -> Result<Grid, CError> {
    let client = clickhouse_client(conn).await?.with_setting("max_result_rows", MAX_ROWS.to_string());
    // Names are bound as identifiers: the crate quotes and escapes them.
    let query = client
        .query("SELECT * FROM ?.? LIMIT ?")
        .bind(clickhouse::sql::Identifier(&table.schema))
        .bind(clickhouse::sql::Identifier(&table.name))
        .bind(MAX_ROWS as u64);
    clickhouse_grid(query, &read_failed("ClickHouse"), false).await
}

// ---------- Trino and Starburst (HTTP protocol) ----------

async fn trino_statement(conn: &Conn, sql: &str, scan: bool) -> Result<Grid, CError> {
    let Conn::Trino { url, user, password, catalog } = conn else {
        return Err(CError::Unreachable);
    };
    let (client, base) = pinned_client("Trino", &format!("{url}/v1/statement")).await?;
    let failed = if scan { scan_failed("Trino") } else { read_failed("Trino") };
    let with_auth = |b: reqwest::RequestBuilder| {
        let b = b
            .header("X-Trino-User", user.as_str())
            .header("X-Trino-Source", "untl")
            .header("accept", "application/json");
        if password.is_empty() { b } else { b.basic_auth(user, Some(password)) }
    };
    let first = with_auth(client.post(base.clone()))
        .header("X-Trino-Catalog", catalog.as_str())
        .header("X-Trino-Session", format!("query_max_execution_time={}s", budget(scan)))
        .header("content-type", "text/plain")
        .body(sql.to_string());
    let (status, mut reply) = http_json("Trino", first).await?;
    if status != 200 {
        return Err(CError::Refused(failed));
    }
    let mut grid = Grid::default();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(budget(scan) + 2);
    loop {
        if reply["error"].is_object() {
            return Err(CError::Refused(failed));
        }
        if grid.columns.is_empty() {
            grid.columns = names_of(&reply["columns"]);
        }
        let mut full = false;
        for row in reply["data"].as_array().into_iter().flatten() {
            let cells: Vec<Value> = row.as_array().into_iter().flatten().map(json_cell).collect();
            let more = if scan { grid.push_scan(cells) } else { grid.push(cells) };
            if !more {
                full = true;
                break;
            }
        }
        let Some(next) = reply["nextUri"].as_str() else {
            break;
        };
        // The next page must be on the same pinned host, port and scheme.
        let next = reqwest::Url::parse(next).map_err(|_| CError::Refused(failed.clone()))?;
        let same = next.scheme() == base.scheme() && next.host_str() == base.host_str() && next.port_or_known_default() == base.port_or_known_default();
        if !same {
            return Err(CError::Refused("Trino sent the next page on another host, which Untl does not follow.".into()));
        }
        if full || tokio::time::Instant::now() > deadline {
            let _ = with_auth(client.delete(next)).send().await;
            if full {
                break;
            }
            return Err(CError::Refused(timeout_text("Trino")));
        }
        let (status, page) = http_json("Trino", with_auth(client.get(next))).await?;
        if status != 200 {
            return Err(CError::Refused(failed));
        }
        reply = page;
        if reply["data"].is_null() && reply["nextUri"].is_string() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    Ok(grid)
}

async fn trino_scan(conn: &Conn) -> Result<Vec<Table>, CError> {
    let grid = trino_statement(conn, &format!("{INFO_SCAN} LIMIT {SCAN_ROWS}"), true).await?;
    Ok(scan_rows(&grid.rows))
}

async fn trino_read(conn: &Conn, table: &Table) -> Result<Grid, CError> {
    trino_statement(conn, &read_sql("trino", table), false).await
}

// ---------- connect and pull (called from inbound_extra) ----------

/// Validate the connect body, scan the schema, and give the body to seal
/// and the meta to keep (label and schema, never a secret).
pub async fn check(kind: &str, body: &Value) -> Outcome<(Value, Value, usize)> {
    let conn = Conn::parse(kind, body)?;
    let tables = conn.scan().await.map_err(|e| Error::bad_text(e.message()))?;
    let meta = json!({"label": conn.label(), "schema": schema_json(&tables)});
    Ok((conn.body(), meta, tables.len()))
}

/// Read the table a list names, using the stored body and schema.
pub async fn fetch(kind: &str, body: &Value, meta: &Value, origin: &str) -> Result<Pulled, CError> {
    let again = || CError::Refused(format!("Connect {} again to pick a table.", provider_name(kind).unwrap_or("the database")));
    let label = extra::unpercent(origin.strip_prefix(kind).and_then(|r| r.strip_prefix(':')).unwrap_or(""));
    let table = table_in(&meta["schema"], &label).ok_or_else(|| {
        CError::Refused(format!("{} has no table {label:?} in the scanned list. Pick a table from the list, or connect again to scan.", provider_name(kind).unwrap_or("The database")))
    })?;
    let conn = Conn::parse(kind, body).map_err(|_| again())?;
    let grid = conn.read(&table).await?;
    Ok(pulled(kind, grid))
}

/// The pull body: one table label, nothing else (no SQL).
pub fn origin(kind: &str, body: &Value) -> Outcome<String> {
    let map = extra::obj(body, &["table"])?;
    let table = extra::plain_field(map, "table", 260)?;
    Ok(format!("{kind}:{}", extra::percent_encode(&table)))
}

#[cfg(test)]
#[path = "warehouses_tests.rs"]
mod tests;
