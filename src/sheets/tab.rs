use crate::api::{Error, Outcome};
use serde_json::{Value, json};

pub struct Tab {
    pub id: i64,
    pub title: String,
    pub matrix: Vec<Vec<String>>,
}

impl Tab {
    pub fn batch(&self) -> Value {
        let row_count = self.matrix.len() as i64;
        let column_count = self.matrix.iter().map(|r| r.len()).max().unwrap_or(0) as i64;
        let rows: Vec<Value> = self
            .matrix
            .iter()
            .map(|row| {
                let values: Vec<Value> = row
                    .iter()
                    .map(|cell| {
                        if cell.is_empty() {
                            json!({})
                        } else {
                            json!({ "userEnteredValue": { "stringValue": cell } })
                        }
                    })
                    .collect();
                json!({ "values": values })
            })
            .collect();
        json!({
            "requests": [
                {
                    "addSheet": {
                        "properties": {
                            "sheetId": self.id,
                            "title": self.title,
                            "gridProperties": {
                                "rowCount": row_count,
                                "columnCount": column_count,
                                "frozenRowCount": 1
                            }
                        }
                    }
                },
                {
                    "updateCells": {
                        "start": {
                            "sheetId": self.id,
                            "rowIndex": 0,
                            "columnIndex": 0
                        },
                        "rows": rows,
                        "fields": "userEnteredValue"
                    }
                }
            ]
        })
    }

    pub fn existing(&self, metadata: &Value) -> Outcome<bool> {
        let mut found = false;
        for sheet in metadata["sheets"]
            .as_array()
            .filter(|x| !x.is_empty())
            .ok_or_else(incomplete)?
        {
            let props = &sheet["properties"];
            let name = props["title"].as_str().ok_or_else(incomplete)?;
            let id = props["sheetId"].as_i64().unwrap_or(0);
            if name.eq_ignore_ascii_case(&self.title) || id == self.id {
                let grid = &props["gridProperties"];
                if found
                    || name != self.title
                    || id != self.id
                    || grid["rowCount"].as_u64() != Some(self.matrix.len() as u64)
                    || grid["columnCount"].as_u64() != Some(self.matrix[0].len() as u64)
                {
                    return Err(conflict());
                }
                found = true;
            }
        }
        Ok(found)
    }

    pub fn check_cells(&self, response: &Value) -> Outcome<()> {
        if !self.existing(response)? || response["sheets"].as_array().is_none_or(|s| s.len() != 1) {
            return Err(conflict());
        }
        let grids = response["sheets"][0]["data"]
            .as_array()
            .ok_or_else(incomplete)?;
        if grids.len() != 1 {
            return Err(incomplete());
        }
        let grid = &grids[0];
        if ["startRow", "startColumn"]
            .iter()
            .any(|key| grid.get(*key).is_some_and(|v| v != 0))
        {
            return Err(incomplete());
        }
        let rows = grid["rowData"].as_array().ok_or_else(incomplete)?;
        // Every exported row ends in a nonempty revision. A truncated response
        // is not a successful read-back, even if the returned prefix matches.
        if rows.len() != self.matrix.len() {
            return Err(conflict());
        }
        for (row, expected) in rows.iter().zip(&self.matrix) {
            let cells = row["values"].as_array().ok_or_else(conflict)?;
            if cells.len() != expected.len() {
                return Err(conflict());
            }
            for (cell, text) in cells.iter().zip(expected) {
                match cell.get("userEnteredValue") {
                    None if text.is_empty() && cell.is_object() => {}
                    Some(Value::Object(value))
                        if value.len() == 1
                            && value.get("stringValue").and_then(Value::as_str)
                                == Some(text.as_str()) => {}
                    _ => return Err(conflict()),
                }
            }
        }
        Ok(())
    }
}

fn incomplete() -> Error {
    Error::bad("Google returned an incomplete sheet. Check the workbook and try again.")
}
pub(super) fn conflict() -> Error {
    Error::conflict(
        "The results tab or its contents changed. Untl will not replace it. Check the spreadsheet before continuing.",
    )
}
