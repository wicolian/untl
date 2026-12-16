use super::tab::Tab;
use crate::api::{Error, Outcome};
use reqwest::{Client, RequestBuilder};
use serde_json::Value;
use std::time::Duration;

pub(super) struct Google<'a> {
    client: Client,
    token: &'a str,
    base: String,
}
const PROPS: &str = "properties(sheetId,title,gridProperties(rowCount,columnCount))";

impl<'a> Google<'a> {
    pub fn new(book: &str, token: &'a str) -> Outcome<Self> {
        if token.is_empty() || token.len() > 8192 || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Error::bad(
                "Enter a current Google access token without spaces or a Bearer prefix.",
            ));
        }
        if book.is_empty()
            || book.len() > 256
            || !book
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(Error::bad("Enter a Google spreadsheet ID or URL."));
        }
        let client = Client::builder()
            .no_proxy()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(7))
            .connect_timeout(Duration::from_secs(4))
            .build()
            .map_err(|_| Error::internal())?;
        Ok(Self {
            client,
            token,
            base: format!("https://sheets.googleapis.com/v4/spreadsheets/{book}"),
        })
    }
    fn get(&self, params: &[(&str, String)]) -> Outcome<RequestBuilder> {
        let mut url = reqwest::Url::parse(&self.base).map_err(|_| Error::internal())?;
        for (key, value) in params {
            url.query_pairs_mut().append_pair(key, value);
        }
        Ok(self.client.get(url))
    }
    async fn send(&self, request: RequestBuilder) -> Outcome<Value> {
        let mut response = request
            .bearer_auth(self.token)
            .send()
            .await
            .map_err(|_| uncertain())?;
        match response.status().as_u16() {
            200 => {}
            401 | 403 => {
                return Err(Error::bad(
                    "Google denied access. Check your token and permission to edit this spreadsheet.",
                ));
            }
            404 => {
                return Err(Error::bad(
                    "Spreadsheet not found. Check the ID and your access.",
                ));
            }
            429 => return Err(Error::throttled()),
            _ => return Err(uncertain()),
        }
        let mut bytes = Vec::new();
        while let Some(part) = response.chunk().await.map_err(|_| uncertain())? {
            if bytes.len() + part.len() > 4 * 1024 * 1024 {
                return Err(uncertain());
            }
            bytes.extend_from_slice(&part);
        }
        serde_json::from_slice(&bytes).map_err(|_| uncertain())
    }
}
pub(super) fn uncertain() -> Error {
    Error::bad(
        "Could not verify the Google Sheet. Preview the same destination again to check whether the results arrived.",
    )
}
impl super::Gateway for Google<'_> {
    async fn metadata(&self) -> Outcome<Value> {
        self.send(self.get(&[(
            "fields",
            format!("spreadsheetId,properties(title),sheets({PROPS})"),
        )])?)
        .await
    }
    async fn read(&self, tab: &Tab) -> Outcome<Value> {
        self.send(self.get(&[
            ("ranges", format!("'{}'", tab.title)),
            (
                "fields",
                format!(
                    "sheets({PROPS},data(startRow,startColumn,rowData(values(userEnteredValue))))"
                ),
            ),
        ])?)
        .await
    }
    async fn create(&self, tab: &Tab) -> Outcome<()> {
        self.send(
            self.client
                .post(format!("{}:batchUpdate", self.base))
                .json(&tab.batch()),
        )
        .await
        .map(|_| ())
    }
}
