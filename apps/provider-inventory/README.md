# Provider Inventory

Keeps a live inventory of every Akash provider's resources, fed by each provider's status stream, and serves it to Console for bid screening, placement options and provider pages. See [CONTEXT.md](./CONTEXT.md) for the domain language and [docs/adr](./docs/adr) for design decisions.

## IP geolocation data

Provider locations (`ip_region`, `ip_country`, `ip_country_code`, `ip_lat`, `ip_lon`) come from DB-IP's free [IP to City Lite](https://db-ip.com/db/download/ip-to-city-lite) database. It is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), which requires attribution. Any page or API documentation that shows these fields must link back to DB-IP:

```html
<a href="https://db-ip.com">IP Geolocation by DB-IP</a>
```

The service downloads the current month's edition when it first needs it (`IP_GEOLOCATION_DATABASE_BASE_URL`, default `https://download.db-ip.com/free`). It falls back to the previous month until the new one is published.
