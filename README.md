# product-catalog-mcp

A read-only **Model Context Protocol (MCP)** server that exposes a product catalog data source to MCP-compatible clients (e.g. Claude Desktop, IDE agents). It demonstrates the core concerns you want in a production MCP integration: **read-only access**, **input validation**, **rate limiting**, and **structured logging**.

The bundled data source is a local JSON file (`data/products.json`) that stands in for a real business system such as Google Sheets, a product database, or a booking calendar. The data-access layer is isolated in `src/dataSource.js` so it can be swapped for a real connector without changing the MCP tool surface.

## Features

- **Read-only tools** – no create/update/delete operations are exposed.
- **Input validation** – every tool input is validated with Zod (`strict` schemas, length limits, regex/enum constraints, range checks).
- **Rate limiting** – fixed-window limiter with both a global cap and a per-tool cap; returns structured `RATE_LIMITED` errors with retry info.
- **Logging** – structured JSON logs to `stderr` and to `logs/server.log` (stdout is reserved for MCP stdio protocol messages).
- **Safe error handling** – validation errors are returned as tool errors with details; internal errors are logged and surfaced as generic failures.
- **MCP annotations** – tools are marked with `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`.

## Tools

| Tool | Description | Input |
|---|---|---|
| `list_products` | Search/filter/list products with pagination and sorting | `query?`, `category?`, `status?`, `minPrice?`, `maxPrice?`, `inStockOnly?`, `limit?`, `offset?`, `sortBy?`, `sortOrder?` |
| `get_product` | Fetch a single product by ID | `id` (required) |
| `list_categories` | List categories with product counts | none |
| `get_inventory_summary` | Aggregate inventory/value summary | none |
| `get_data_source_info` | Metadata about the backing data source | none |

## Project structure

```text
.
├── data/
│   └── products.json        # Demo business data source (product catalog)
├── dist/                    # Production build output (generated)
├── logs/                    # Runtime log output (created automatically)
├── scripts/
│   └── build.mjs            # esbuild production bundle script
├── src/
│   ├── index.js             # MCP server, tool registration, validation, rate limiting
│   ├── dataSource.js        # Read-only data access layer (swap for real connector)
│   ├── logger.js            # Structured JSON logger (stderr + file)
│   └── rateLimiter.js       # Fixed-window in-memory rate limiter
├── package.json
└── README.md
```

## Requirements

- Node.js 18+ (tested with Node 20+)
- npm

## Install

```bash
npm install
```

## Run (development)

The server uses MCP over **stdio** (the standard transport for local MCP servers):

```bash
npm start
```

For a syntax check:

```bash
npm run check
```

## Build for production

Build a single-file, minified Node bundle:

```bash
npm run build
```

This produces:

- `dist/index.js` — bundled/minified ESM server (includes dependencies)
- `dist/index.js.map` — sourcemap

Run the production build:

```bash
npm run start:prod
```

Or directly:

```bash
node dist/index.js
```

### Production notes

- The production artifact is the `dist/` bundle **plus** the `data/` directory (the demo data source is read from disk at runtime).
- By default the server looks for `data/products.json` relative to the current working directory, then falls back to the source-layout location. You can override the data file path with `PRODUCT_DATA_FILE`.
- Logs are written to `stderr` and `logs/server.log` (relative to the running module location). Make sure the process has write permission if file logging is desired.
- For deployment, run the process under a supervisor (systemd, PM2, Docker, Windows service wrapper) and set env vars explicitly.

## Configure in an MCP client

Example Claude Desktop / MCP client configuration (production build):

```json
{
  "mcpServers": {
    "product-catalog": {
      "command": "node",
      "args": ["C:/path/to/product-catalog-mcp/dist/index.js"],
      "env": {
        "LOG_LEVEL": "info",
        "RATE_LIMIT_WINDOW_MS": "60000",
        "RATE_LIMIT_MAX_REQUESTS": "60",
        "RATE_LIMIT_MAX_PER_TOOL": "20",
        "PRODUCT_DATA_FILE": "C:/path/to/product-catalog-mcp/data/products.json"
      }
    }
  }
}
```

Adjust paths to match your local checkout.

## Configuration (environment variables)

| Variable | Default | Description |
|---|---:|---|
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in milliseconds |
| `RATE_LIMIT_MAX_REQUESTS` | `60` | Max total tool calls per window |
| `RATE_LIMIT_MAX_PER_TOOL` | `20` | Max calls per tool per window |
| `PRODUCT_DATA_FILE` | auto-detected | Absolute/relative path to the product JSON data file |

## Example tool calls

### List products (filtered)

```json
{
  "name": "list_products",
  "arguments": {
    "category": "electronics",
    "inStockOnly": true,
    "sortBy": "price",
    "sortOrder": "asc",
    "limit": 5
  }
}
```

### Get a product by ID

```json
{
  "name": "get_product",
  "arguments": {
    "id": "P-1001"
  }
}
```

### Validation error example

Calling `get_product` with an invalid ID:

```json
{
  "name": "get_product",
  "arguments": {
    "id": "../etc/passwd"
  }
}
```

Returns a tool error with `code: "VALIDATION_ERROR"` and issue details.

### Rate limit error example

When the limit is exceeded, the server returns:

```json
{
  "error": "Rate limit exceeded. Please retry later.",
  "details": {
    "code": "RATE_LIMITED",
    "scope": "tool",
    "tool": "list_products",
    "retryAfterSeconds": 12,
    "resetAt": "2026-05-15T12:00:00.000Z"
  }
}
```

## Logging

Logs are written as JSON lines to:

- `stderr` (safe for stdio MCP transport)
- `logs/server.log`

Each entry includes a timestamp, level, service name, message, and structured metadata (tool name, duration, validation issues, rate-limit details, etc.). **Do not log sensitive data** (credentials, PII, secrets).

## Security / design notes

- **Read-only by design:** the data layer exposes only read functions; no mutation tools exist.
- **Strict validation:** schemas use `zod` with `.strict()` to reject unknown fields.
- **Defensive limits:** query lengths, numeric ranges, pagination caps, and regex-constrained IDs prevent abuse and accidental over-fetching.
- **Rate limiting:** protects the backing data source from bursty or runaway clients.
- **No stdout logging:** required for MCP stdio transport correctness.

## Swapping in a real data source

To connect a real business system, replace or extend `src/dataSource.js`:

- **Google Sheets:** use Google Sheets API (service account), map rows to product records, add caching/TTL and API quota handling.
- **Product database:** use a read-only DB user/role and parameterized queries; keep validation in the MCP layer.
- **Booking calendar:** expose read-only tools like `list_bookings`, `get_booking`, `get_availability`; enforce date-range limits and PII redaction.

Keep the MCP tool handlers thin: validate input -> check rate limit -> call data layer -> return structured result.

## License

MIT
