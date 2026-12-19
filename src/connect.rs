//! One-shot reads. Neither the client nor any credentials outlive a pull.
use crate::api::{Error, Outcome};
use reqwest::{Client, RequestBuilder, StatusCode, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use tokio::time::{sleep, timeout};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectRequest {
    provider: String,
    host: String,
    resource: String,
    question: String,
    token: String,
}

const LIMIT: &str = "Choose a smaller result with at most 500 records and 40 fields.";
const INCOMPLETE: &str =
    "The provider returned only part of the result. Request fewer rows or fields.";
const INVALID: &str = "The provider returned an unexpected result. Request a single table.";
const EMPTY: &str = "No records found. Choose a range or query with data.";
const TIMEOUT: &str = "The provider took too long. Try a smaller request.";
const MAX_BYTES: usize = 8 * 1024 * 1024;

pub async fn fetch(input: ConnectRequest) -> Outcome<Value> {
    if input.token.is_empty() || !input.token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Error::bad(
            "Enter an access token without the Bearer prefix or spaces.",
        ));
    }
    if input.resource.trim().is_empty() || input.question.trim().is_empty() {
        return Err(Error::bad(
            "Enter the resource and the question, range or dimensions.",
        ));
    }
    let client = Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| Error::internal())?;
    timeout(Duration::from_secs(60), async {
        match input.provider.as_str() {
            "sheets" => sheets(&client, &input).await,
            "snowflake" => snowflake(&client, &input).await,
            "genie" => genie(&client, &input).await,
            _ => Err(Error::bad(
                "Choose Google Sheets, Snowflake or Databricks Genie.",
            )),
        }
    })
    .await
    .map_err(|_| Error::bad(TIMEOUT))?
}

// Validate the raw authority before any URL normalization. Only public cloud
// workspace/account hostnames are accepted, with optional HTTPS and root slash.
pub(crate) fn base(host: &str, provider: &str) -> Outcome<String> {
    let host = host.strip_prefix("https://").unwrap_or(host);
    let host = host.strip_suffix('/').unwrap_or(host).to_ascii_lowercase();
    let valid = host.len() <= 253
        && host.split('.').all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    let labels: Vec<_> = host.splitn(6, '.').collect();
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let allowed = match (provider, labels.as_slice()) {
        ("genie", [workspace, "cloud", "databricks", "com"]) => *workspace != "accounts",
        ("genie", [workspace, shard, "azuredatabricks", "net"]) => {
            workspace.strip_prefix("adb-").is_some_and(digits) && digits(shard)
        }
        ("genie", [workspace, shard, "gcp", "databricks", "com"]) => {
            digits(workspace) && digits(shard)
        }
        ("snowflake", [account, "snowflakecomputing", "com"]) => *account != "app",
        ("snowflake", [_, region, "snowflakecomputing", "com"])
        | (
            "snowflake",
            [
                _,
                region,
                "aws" | "azure" | "gcp",
                "snowflakecomputing",
                "com",
            ],
        ) => *region != "privatelink",
        _ => false,
    };
    if !valid || !allowed {
        return Err(Error::bad(match provider {
            "genie" => "Enter the HTTPS Databricks workspace host without a path or port.",
            _ => "Enter the Snowflake account host, e.g. org-account.snowflakecomputing.com.",
        }));
    }
    Ok(format!("https://{host}"))
}

fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn remote_id(value: &Value) -> Outcome<&str> {
    value
        .as_str()
        .filter(|s| id(s))
        .ok_or_else(|| Error::bad(INVALID))
}

// Never forward upstream error bodies, request URLs or transport diagnostics.
async fn request(builder: RequestBuilder, input: &ConnectRequest) -> Outcome<(StatusCode, Value)> {
    let snow = input.provider == "snowflake";
    let builder = if snow {
        builder
            .header("X-Snowflake-Authorization-Token-Type", "OAUTH")
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
    } else {
        builder
    };
    let mut response = builder
        .bearer_auth(&input.token)
        .send()
        .await
        .map_err(|e| {
            Error::bad(if e.is_timeout() {
                TIMEOUT
            } else {
                "Could not reach the provider. Check the host and try again."
            })
        })?;
    let status = response.status();
    match status.as_u16() {
        200 | 202 => {}
        429 if snow => {} // SQL API also returns QueryStatus while a statement runs.
        401 | 403 => {
            return Err(Error::bad(
                "Check that the token is current and has read access to this resource.",
            ));
        }
        404 => return Err(Error::bad("Resource not found. Check the ID and account.")),
        413 => return Err(Error::bad(LIMIT)),
        429 => return Err(Error::bad("Provider rate limit reached. Try again later.")),
        400 | 422 => {
            return Err(Error::bad(match input.provider.as_str() {
                "snowflake" => {
                    "Check the semantic view, dimensions, metrics and default warehouse."
                }
                "sheets" => "Check the spreadsheet ID and A1 range, e.g. Sheet1!A1:D50.",
                _ => "Check the Genie space ID and ask a question about its data.",
            }));
        }
        300..=399 => {
            return Err(Error::bad(
                "Use the direct provider host. Redirects are disabled.",
            ));
        }
        _ => {
            return Err(Error::bad(
                "The provider could not complete the request. Try again later.",
            ));
        }
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::bad(INCOMPLETE))? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(Error::bad(
                "The response exceeds 8 MiB. Request fewer rows or fields.",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| Error::bad(INVALID))?;
    if status == StatusCode::TOO_MANY_REQUESTS && data["statementHandle"].is_null() {
        return Err(Error::bad("Provider rate limit reached. Try again later."));
    }
    Ok((status, data))
}

fn array(value: &Value) -> Outcome<&[Value]> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| Error::bad(INVALID))
}

// SQL APIs return strings even for decimals and large IDs. Keep these lossless.
// Sheets alone omits trailing empty cells and can contain entirely blank rows.
fn table(
    origin: &str,
    description: &str,
    columns: &[Value],
    data: &[Value],
    sheet: bool,
) -> Outcome<Value> {
    if columns.len() > 40 || data.len() > 500 {
        return Err(Error::bad(LIMIT));
    }
    let mut fields = Vec::new();
    for column in columns {
        let name = if sheet { column } else { &column["name"] };
        let name = name.as_str().unwrap_or_default().trim();
        if name.is_empty() || fields.contains(&name) {
            return Err(Error::bad(
                "Use a distinct, nonempty text heading for every field.",
            ));
        }
        crate::model::label(name)?;
        fields.push(name);
    }
    let mut rows = Vec::new();
    for row in data {
        let cells = array(row)?;
        if cells.len() > 40 {
            return Err(Error::bad(LIMIT));
        }
        if cells.len() > fields.len() || (!sheet && cells.len() != fields.len()) {
            return Err(Error::bad(
                "The rows do not match the headings. Check the selected columns.",
            ));
        }
        if cells.iter().any(|v| v.is_array() || v.is_object()) {
            return Err(Error::bad(
                "Choose fields containing only text, numbers or booleans.",
            ));
        }
        if cells
            .iter()
            .all(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()))
        {
            if sheet {
                continue;
            }
            return Err(Error::bad(
                "The query returned an empty record. Include a field with a value in every row.",
            ));
        }
        let record: serde_json::Map<_, _> = fields
            .iter()
            .enumerate()
            .map(|(i, field)| {
                (
                    field.to_string(),
                    cells.get(i).cloned().unwrap_or(Value::Null),
                )
            })
            .collect();
        rows.push(record);
    }
    if fields.is_empty() || rows.is_empty() {
        return Err(Error::bad(EMPTY));
    }
    Ok(json!({"fields":fields, "rows":rows, "description":description, "origin":origin}))
}

fn sheet_url(input: &ConnectRequest) -> Outcome<Url> {
    if !input.host.is_empty() || !id(&input.resource) {
        return Err(Error::bad(
            "Leave the host blank and enter the spreadsheet ID from its URL.",
        ));
    }
    let range = input.question.trim();
    if matches!(range, "" | "." | "..") || range.chars().any(char::is_control) {
        return Err(Error::bad("Enter an A1 range, e.g. Sheet1!A1:D50."));
    }
    let mut url = Url::parse("https://sheets.googleapis.com/v4/spreadsheets")
        .map_err(|_| Error::internal())?;
    url.path_segments_mut()
        .map_err(|_| Error::internal())?
        .push(&input.resource)
        .push("values")
        .push(range);
    url.set_query(Some("majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING"));
    Ok(url)
}

async fn sheets(client: &Client, input: &ConnectRequest) -> Outcome<Value> {
    let (_, data) = request(client.get(sheet_url(input)?), input).await?;
    sheet_table(input, &data)
}

fn sheet_table(input: &ConnectRequest, data: &Value) -> Outcome<Value> {
    let (header, rows) = data["values"]
        .as_array()
        .and_then(|v| v.split_first())
        .ok_or_else(|| Error::bad(EMPTY))?;
    table(
        &input.resource,
        input.question.trim(),
        array(header)?,
        rows,
        true,
    )
}

// Accept unquoted identifiers only. Quote their uppercase equivalents so even
// a keyword is an identifier, never a clause, wildcard or expression.
fn qualified(s: &str, view: bool) -> Outcome<String> {
    let parts: Vec<_> = s.trim().splitn(4, '.').collect();
    let valid = if view {
        parts.len() == 3
    } else {
        (1..=2).contains(&parts.len())
    };
    if !valid
        || !parts.iter().all(|p| {
            (1..=255).contains(&p.len())
                && (p.as_bytes()[0].is_ascii_alphabetic() || p.starts_with('_'))
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$'))
        })
    {
        return Err(Error::bad(if view {
            "Enter a semantic view as DB.SCHEMA.VIEW using unquoted names."
        } else {
            "Use dimension names separated by commas, optionally followed by | and metric names. Use unquoted names like orders.region."
        }));
    }
    Ok(format!(
        "\"{}\"",
        s.trim().to_ascii_uppercase().replace('.', "\".\"")
    ))
}

fn statement(resource: &str, question: &str) -> Outcome<String> {
    let view = qualified(resource, true)?;
    let (dimensions, metrics) = match question.split_once('|') {
        Some((d, m)) => (d, Some(m)),
        None => (question, None),
    };
    if dimensions.split(',').count() + metrics.map_or(0, |m| m.split(',').count()) > 40 {
        return Err(Error::bad(LIMIT));
    }
    let fields = |s: &str| -> Outcome<String> {
        Ok(s.split(',')
            .map(|v| qualified(v, false))
            .collect::<Outcome<Vec<_>>>()?
            .join(", "))
    };
    let mut sql = format!("SELECT * FROM SEMANTIC_VIEW({view}");
    if let Some(m) = metrics {
        sql.push_str(&format!(" METRICS {}", fields(m)?));
    }
    sql.push_str(&format!(" DIMENSIONS {}) LIMIT 501", fields(dimensions)?));
    Ok(sql)
}

async fn snowflake(client: &Client, input: &ConnectRequest) -> Outcome<Value> {
    let root = format!("{}/api/v2/statements", base(&input.host, "snowflake")?);
    let sql = statement(&input.resource, &input.question)?;
    let mut req = client.post(&root).json(&json!({
        "statement":sql, "timeout":55,
        "parameters":{"DATE_OUTPUT_FORMAT":"YYYY-MM-DD","TIME_OUTPUT_FORMAT":"HH24:MI:SS.FF9",
            "TIMESTAMP_NTZ_OUTPUT_FORMAT":"YYYY-MM-DD HH24:MI:SS.FF9",
            "TIMESTAMP_LTZ_OUTPUT_FORMAT":"YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM",
            "TIMESTAMP_TZ_OUTPUT_FORMAT":"YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM"}
    }));
    loop {
        let (status, data) = request(req, input).await?;
        if status == StatusCode::OK {
            return snow_table(&input.resource, &data);
        }
        let handle = remote_id(&data["statementHandle"])?;
        sleep(Duration::from_secs(2)).await;
        req = client.get(format!("{root}/{handle}"));
    }
}

fn snow_table(resource: &str, data: &Value) -> Outcome<Value> {
    let meta = &data["resultSetMetaData"];
    if data["code"] == "391908" || meta["numRows"].as_u64().is_some_and(|n| n > 500) {
        return Err(Error::bad(LIMIT));
    }
    // jsonv2 has no leading row number. Column zero is the first selected value.
    let rows = array(&data["data"])?;
    if meta["numRows"].as_u64() != Some(rows.len() as u64)
        || meta["partitionInfo"]
            .as_array()
            .is_some_and(|p| p.len() > 1)
    {
        return Err(Error::bad(INCOMPLETE));
    }
    table(
        resource,
        &format!("Snowflake semantic view {resource}"),
        array(&meta["rowType"])?,
        rows,
        false,
    )
}

async fn genie(client: &Client, input: &ConnectRequest) -> Outcome<Value> {
    let host = base(&input.host, "genie")?;
    if !id(&input.resource) {
        return Err(Error::bad(
            "Enter the Genie space ID, without the workspace URL.",
        ));
    }
    let space = format!("{host}/api/2.0/genie/spaces/{}", input.resource);
    // Title and description are top-level. The edit-only serialized_space
    // export includes instructions and SQL and is deliberately never requested.
    let start = client
        .post(format!("{space}/start-conversation"))
        .json(&json!({"content":input.question}));
    let metadata = client.get(&space).timeout(Duration::from_secs(3));
    let (started, metadata) = tokio::join!(request(start, input), request(metadata, input));
    let (_, start) = started?;
    let description = match metadata {
        Ok((_, space)) => space_description(&space),
        Err(_) => String::new(),
    };
    let conversation = remote_id(&start["conversation_id"])?;
    let message = remote_id(&start["message_id"])?;
    let url = format!("{space}/conversations/{conversation}/messages/{message}");
    let result_url = loop {
        sleep(Duration::from_secs(2)).await;
        let (_, msg) = request(client.get(&url), input).await?;
        if let Some(attachment) = query_attachment(&msg)? {
            break format!("{url}/attachments/{attachment}/query-result");
        }
    };
    let result = loop {
        let (_, body) = request(client.get(&result_url), input).await?;
        match body["statement_response"]["status"]["state"].as_str() {
            Some("PENDING" | "RUNNING") => sleep(Duration::from_secs(2)).await,
            Some("SUCCEEDED") => break body,
            Some(_) => {
                return Err(Error::bad(
                    "Genie could not finish the query. Try a narrower question.",
                ));
            }
            None => return Err(Error::bad(INVALID)),
        }
    };
    genie_table(&input.resource, &description, &result)
}

fn space_description(space: &Value) -> String {
    ["title", "description"]
        .iter()
        .filter_map(|&k| space[k].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" — ")
        .chars()
        .take(500)
        .collect()
}

fn query_attachment(message: &Value) -> Outcome<Option<&str>> {
    match message["status"].as_str() {
        Some(
            "SUBMITTED" | "FETCHING_METADATA" | "FILTERING_CONTEXT" | "ASKING_AI"
            | "PENDING_WAREHOUSE" | "EXECUTING_QUERY",
        ) => return Ok(None),
        Some("COMPLETED") => {}
        Some("QUERY_RESULT_EXPIRED") => {
            return Err(Error::bad("The Genie result expired. Ask again."));
        }
        Some("CANCELLED" | "FAILED") => {
            return Err(Error::bad(
                "Genie could not answer. Check warehouse access or rephrase the question.",
            ));
        }
        _ => return Err(Error::bad(INVALID)),
    }
    let mut queries = message["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["query"].is_object());
    let query = queries
        .next()
        .ok_or_else(|| Error::bad("Genie returned no table. Ask for specific fields and rows."))?;
    if queries.next().is_some() {
        return Err(Error::bad(
            "Genie returned several tables. Ask for a single result.",
        ));
    }
    remote_id(&query["attachment_id"]).map(Some)
}

fn genie_table(resource: &str, description: &str, body: &Value) -> Outcome<Value> {
    let statement = &body["statement_response"];
    let manifest = &statement["manifest"];
    let result = &statement["result"];
    if manifest["total_row_count"]
        .as_u64()
        .is_some_and(|n| n > 500)
        || manifest["truncated"] == true
    {
        return Err(Error::bad(LIMIT));
    }
    if manifest["total_row_count"] == 0 {
        return Err(Error::bad(EMPTY));
    }
    let rows = array(&result["data_array"])?;
    if manifest["total_row_count"].as_u64() != Some(rows.len() as u64)
        || manifest["total_chunk_count"]
            .as_u64()
            .is_some_and(|n| n > 1)
        || result["row_offset"].as_u64().is_some_and(|n| n != 0)
        || result["row_count"]
            .as_u64()
            .is_some_and(|n| n != rows.len() as u64)
        || !result["next_chunk_index"].is_null()
        || !result["next_chunk_internal_link"].is_null()
    {
        return Err(Error::bad(INCOMPLETE));
    }
    table(
        resource,
        description,
        array(&manifest["schema"]["columns"])?,
        rows,
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_direct_provider_hosts_are_accepted() {
        for (provider, host) in [
            ("genie", "adb-1234567890123456.7.azuredatabricks.net"),
            ("genie", "org.cloud.databricks.com"),
            ("genie", "1234567890123456.0.gcp.databricks.com"),
            ("snowflake", "org-analytics.snowflakecomputing.com"),
            ("snowflake", "xyz12345.eu-west-1.aws.snowflakecomputing.com"),
        ] {
            let expected = format!("https://{host}");
            assert_eq!(base(&format!("{expected}/"), provider).unwrap(), expected);
            for bad in [
                format!("http://{host}"),
                format!("{host}.example.org"),
                format!("{host}:443"),
                format!("{host}@example.org"),
                format!("x@{host}"),
                format!("{host}/api"),
                format!("{host}?path"),
            ] {
                assert!(base(&bad, provider).is_err());
            }
        }
        assert!(base("org-account.snowflakecomputing.com", "genie").is_err());
        assert!(base("x.cloud.databricks.com", "snowflake").is_err());
    }

    #[test]
    fn sheets_uses_one_range_and_preserves_cell_types_and_blanks() {
        let mut input: ConnectRequest = serde_json::from_value(json!({
            "provider":"sheets", "resource":"sheet_1", "host":"",
            "question":"'Q&A #1'!A1:C4", "token":"fixture"
        }))
        .unwrap();
        let url = sheet_url(&input).unwrap();
        assert_eq!(url.host_str(), Some("sheets.googleapis.com"));
        assert!(url.path().ends_with("/values/'Q&A%20%231'!A1:C4"));
        assert!(url.fragment().is_none());
        let data = json!({"majorDimension":"ROWS", "values":[
            ["Item","Price","In stock"],["A",0,false],[],["B",1.25]
        ]});
        assert_eq!(
            sheet_table(&input, &data).unwrap(),
            json!({
                "fields":["Item","Price","In stock"],"rows":[
                    {"Item":"A","Price":0,"In stock":false},{"Item":"B","Price":1.25,"In stock":null}
                ],"description":"'Q&A #1'!A1:C4","origin":"sheet_1"
            })
        );
        assert!(sheet_table(&input, &json!({"values":[["id","id"],["a","b"]]})).is_err());
        input.host = "example.org".into();
        assert!(sheet_url(&input).is_err());
    }

    #[test]
    fn semantic_view_accepts_only_qualified_names_and_fixed_projection() {
        assert_eq!(
            statement("sales.public.orders", "t.region, city | t.revenue").unwrap(),
            r#"SELECT * FROM SEMANTIC_VIEW("SALES"."PUBLIC"."ORDERS" METRICS "T"."REVENUE" DIMENSIONS "T"."REGION", "CITY") LIMIT 501"#
        );
        for invalid in [
            "*",
            "lower(city)",
            "a.b.c",
            "city | ",
            "city | count(*)",
            "city WHERE true",
            "city,",
        ] {
            assert!(statement("db.schema.view", invalid).is_err());
        }
        assert!(statement("db.schema.view LIMIT 1", "city").is_err());
        assert!(statement("db.view", "city").is_err());
    }

    #[test]
    fn snowflake_jsonv2_keeps_column_zero_and_rejects_partial_results() {
        let mut data = json!({
            "resultSetMetaData":{"numRows":1,"rowType":[{"name":"ORDER_ID"},{"name":"AMOUNT"}],
                "partitionInfo":[{"rowCount":1}]},
            "data":[["000010","123456789012345678.91"]]
        });
        assert_eq!(
            snow_table("DB.S.V", &data).unwrap()["rows"],
            json!([{"ORDER_ID":"000010","AMOUNT":"123456789012345678.91"}])
        );
        data["resultSetMetaData"]["numRows"] = json!(2);
        assert!(snow_table("DB.S.V", &data).is_err());
    }

    #[test]
    fn genie_waits_for_the_query_attachment_and_reads_only_its_result() {
        assert_eq!(
            query_attachment(&json!({"status":"EXECUTING_QUERY"})).unwrap(),
            None
        );
        let message = json!({"status":"COMPLETED","attachments":[
            {"attachment_id":"t","text":{"content":"Summary"}},
            {"attachment_id":"q","query":{"query":"SELECT ..."}}
        ]});
        assert_eq!(query_attachment(&message).unwrap(), Some("q"));
        assert!(query_attachment(&json!({"status":"COMPLETED","attachments":[]})).is_err());
        let description = space_description(&json!({"title":"Sales","description":"By region",
            "serialized_space":"{\"instructions\":{}}"}));
        assert_eq!(description, "Sales — By region");
        let mut data = json!({"statement_response":{
            "manifest":{"total_row_count":1,"total_chunk_count":1,"truncated":false,
                "schema":{"columns":[{"name":"region","position":0},{"name":"count","position":1}]}},
            "result":{"row_offset":0,"row_count":1,"data_array":[["West","340"]]},
            "status":{"state":"SUCCEEDED"}
        }});
        assert_eq!(
            genie_table("space", &description, &data).unwrap(),
            json!({
                "fields":["region","count"],"rows":[{"region":"West","count":"340"}],
                "description":"Sales — By region","origin":"space"
            })
        );
        data["statement_response"]["result"]["row_offset"] = json!(1);
        assert!(genie_table("space", &description, &data).is_err());
        data["statement_response"]["result"]["row_offset"] = json!(0);
        data["statement_response"]["manifest"]["truncated"] = json!(true);
        assert!(genie_table("space", &description, &data).is_err());
    }

    #[test]
    fn snapshot_limits_are_inclusive_and_never_silently_truncate() {
        let headings: Vec<_> = (0..41).map(|i| json!(format!("field{i}"))).collect();
        let rows = vec![json!([1]); 501];
        let snapshot = table("id", "", &headings[..40], &rows[..500], true).unwrap();
        assert_eq!(snapshot["rows"].as_array().unwrap().len(), 500);
        assert!(table("id", "", &headings[..40], &rows, true).is_err());
        assert!(table("id", "", &headings, &rows[..500], true).is_err());
    }
}
