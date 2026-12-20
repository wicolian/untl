mod actions;
mod agent;
mod agui;
mod agent_apps;
mod api;
mod appfile;
mod apps;
mod assist;
mod brand;
mod brand_import;
mod autofix;
mod builder;
mod chain;
mod assignments;
mod checks;
mod cloud;
mod connect;
mod connectors;
mod context;
mod crm;
mod inbound;
mod inbound_extra;
mod db;
mod pgstore;
mod demo;
mod duration;
mod embed_token;
mod engine;
mod evidence;
mod forward;
mod generator;
mod github;
mod github_push;
mod guest_data;
mod guide;
mod hands;
mod history;
mod import;
mod hosted;
mod identity;
mod license;
mod live;
mod manifest;
mod packages;
mod vendor;
mod limited;
mod live_queries;
mod map;
mod market;
mod members;
mod sso;
mod model;
mod oauth;
mod pairing;
mod participant_agents;
mod plans;
mod products;
mod projects;
mod receipts;
mod recall;
mod records;
mod referral;
mod reminders;
mod rows;
mod scope;
mod search;
mod sheets;
mod site;
mod slack;
mod slack_front;
mod spec;
mod sources;
mod standins;
mod steps;
mod store;
mod summary;
mod tables;
mod templates;
mod tools;
mod usage;
mod voice;
mod writeback;
mod warehouses;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--step") {
        return steps::stdin_mode().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--assist") {
        return assist::stdin_mode().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--guest-pull") {
        return guest_data::pull_mode().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--build") {
        return builder::hosted::build().await;
    }
    license::verify()?;
    if std::env::args().nth(1).as_deref() == Some("--export-sqlite") {
        let out = std::env::args().nth(2).ok_or("usage: untl --export-sqlite FILE")?;
        let file = std::env::var_os("UNTL_DB").map(Into::into).unwrap_or_else(|| ".untl/state.sqlite3".into());
        return db::export_sqlite(file, std::path::PathBuf::from(out)).await;
    }
    if std::env::args().nth(1).as_deref() == Some("--upload-sqlite") {
        let file = std::env::args().nth(2).ok_or("usage: untl --upload-sqlite FILE")?;
        return db::upload_sqlite(std::path::PathBuf::from(file));
    }
    if std::env::args().nth(1).as_deref() == Some("--build-save") {
        return builder::hosted::save().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--retire") {
        return hosted::retire().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--hands") {
        return hands::task().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--adopt") {
        return hosted::adopt().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--footer") {
        return hosted::footer().await;
    }
    if std::env::args().nth(1).as_deref() == Some("--invoke") {
        return hosted::invoke().await;
    }
    let address = std::env::var("UNTL_ADDR").unwrap_or_else(|_| "127.0.0.1:4317".into());
    let address: std::net::SocketAddr = address.parse()?;
    // A container publishes its port through its own network boundary (compose
    // port mapping, a Kubernetes Service), so the image opts in to a wider bind.
    let remote = std::env::var("UNTL_ALLOW_REMOTE").is_ok_and(|v| v == "1");
    if !address.ip().is_loopback() && !remote {
        return Err("UNTL_ADDR must be a loopback socket address".into());
    }
    // UNTL_TAILNET_LOGIN trusts the Tailscale-User-Login header, which only
    // Tailscale Serve on the same host can set. A remote bind lets any client send it.
    if remote && std::env::var_os("UNTL_TAILNET_LOGIN").is_some() {
        return Err("UNTL_TAILNET_LOGIN needs a loopback UNTL_ADDR behind Tailscale Serve; unset it when UNTL_ALLOW_REMOTE=1".into());
    }
    if std::env::var("UNTL_DATABASE_URL").is_ok_and(|v| !v.trim().is_empty()) {
        connectors::shared_key_ready()?;
    }
    let database = db::Database::open(
        std::env::var_os("UNTL_DB")
            .map(Into::into)
            .unwrap_or_else(|| ".untl/state.sqlite3".into()),
    )?;
    // With Postgres storage (several servers) only the leader runs these.
    let db = database.clone();
    database.background(move || db.clone().sweep());
    let db = database.clone();
    database.background(move || cloud::reclaim(db.clone()));
    let db = database.clone();
    database.background(move || apps::retention::sweep(db.clone()));
    let db = database.clone();
    database.background(move || hands::sweep(db.clone()));
    let db = database.clone();
    database.background(move || slack_front::alert_sweep(db.clone()));
    let db = database.clone();
    database.background(move || crm::sweep(db.clone()));
    let listener = tokio::net::TcpListener::bind(address).await?;
    axum::serve(
        listener,
        api::router(database, "web/dist".into())
            .into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod pgstore_tests;
#[cfg(test)]
mod live_tests;
#[cfg(test)]
mod hands_tests;
#[cfg(test)]
mod projects_tests;
#[cfg(test)]
mod store_tests;
#[cfg(test)]
mod import_tests;
#[cfg(test)]
mod slack_front_tests;
#[cfg(test)]
mod identity_tests;
#[cfg(test)]
mod members_tests;
#[cfg(test)]
mod share_tests;
#[cfg(test)]
mod map_tests;
#[cfg(test)]
mod team_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod crm_tests;
#[cfg(test)]
mod actions_tests;
