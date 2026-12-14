import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createLogger } from "./logger.js";
import { RateLimiter } from "./rateLimiter.js";
import {
  getDataSourceInfo,
  getInventorySummary,
  getProductById,
  listCategories,
  listProducts,
} from "./dataSource.js";

const logger = createLogger({
  service: "product-catalog-mcp",
  level: process.env.LOG_LEVEL ?? "info",
});

const rateLimiter = new RateLimiter({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000),
  maxRequests: Number(process.env.RATE_LIMIT_MAX_REQUESTS ?? 60),
  maxPerTool: Number(process.env.RATE_LIMIT_MAX_PER_TOOL ?? 20),
});

// ---------- Input schemas (validation) ----------

const emptyObjectSchema = z.object({}).strict();

const listProductsSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1, "query must not be empty")
      .max(100, "query must be 100 characters or fewer")
      .optional(),
    category: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .regex(/^[a-zA-Z0-9 _-]+$/, "category contains invalid characters")
      .optional(),
    status: z.enum(["active", "out_of_stock", "discontinued"]).optional(),
    minPrice: z.number().min(0).max(1_000_000).optional(),
    maxPrice: z.number().min(0).max(1_000_000).optional(),
    inStockOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).default(10),
    offset: z.number().int().min(0).max(10_000).default(0),
    sortBy: z.enum(["name", "price", "stock", "updatedAt", "category"]).default("updatedAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      typeof val.minPrice === "number" &&
      typeof val.maxPrice === "number" &&
      val.minPrice > val.maxPrice
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "minPrice must be less than or equal to maxPrice",
        path: ["minPrice"],
      });
    }
  });

const getProductByIdSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1, "id is required")
      .max(30, "id is too long")
      .regex(/^[A-Za-z0-9_-]+$/, "id must contain only letters, numbers, hyphens, or underscores"),
  })
  .strict();

// ---------- Tool definitions ----------

const TOOLS = [
  {
    name: "list_products",
    description:
      "List products from the catalog with optional filters. Read-only. Supports search, category/status filters, price range, pagination, and sorting.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search term matched against id, sku, name, category, supplier, and status.",
        },
        category: {
          type: "string",
          description: "Exact category filter (e.g. electronics, furniture, stationery, accessories).",
        },
        status: {
          type: "string",
          enum: ["active", "out_of_stock", "discontinued"],
          description: "Filter by product status.",
        },
        minPrice: { type: "number", description: "Minimum price (inclusive)." },
        maxPrice: { type: "number", description: "Maximum price (inclusive)." },
        inStockOnly: {
          type: "boolean",
          description: "When true, return only active products with stock > 0.",
        },
        limit: {
          type: "integer",
          description: "Max items to return (1-50). Default 10.",
          default: 10,
        },
        offset: {
          type: "integer",
          description: "Number of items to skip for pagination. Default 0.",
          default: 0,
        },
        sortBy: {
          type: "string",
          enum: ["name", "price", "stock", "updatedAt", "category"],
          description: "Field to sort by. Default updatedAt.",
          default: "updatedAt",
        },
        sortOrder: {
          type: "string",
          enum: ["asc", "desc"],
          description: "Sort direction. Default desc.",
          default: "desc",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_product",
    description:
      "Get a single product by its product ID (e.g. P-1001). Read-only. Returns the full product record or a not-found error.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The product ID to look up (example: P-1001).",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list_categories",
    description:
      "List all product categories with the number of products in each category. Read-only.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_inventory_summary",
    description:
      "Get an aggregate inventory summary including totals, stock counts, inventory value, and per-category breakdown. Read-only.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_data_source_info",
    description:
      "Return metadata about the underlying data source (type, record count, read-only status). Useful for debugging and transparency.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

// ---------- Helpers ----------

function asTextResult(payload) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function asErrorResult(message, details = undefined) {
  const payload = { error: message };
  if (details !== undefined) payload.details = details;
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function formatZodError(error) {
  return error.issues.map((issue) => ({
    path: issue.path.join(".") || "(root)",
    message: issue.message,
    code: issue.code,
  }));
}

function validateArgs(toolName, args) {
  switch (toolName) {
    case "list_products":
      return listProductsSchema.parse(args ?? {});
    case "get_product":
      return getProductByIdSchema.parse(args ?? {});
    case "list_categories":
    case "get_inventory_summary":
    case "get_data_source_info":
      return emptyObjectSchema.parse(args ?? {});
    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

async function handleToolCall(name, args) {
  const validated = validateArgs(name, args);

  switch (name) {
    case "list_products": {
      const result = listProducts(validated);
      return asTextResult(result);
    }
    case "get_product": {
      const product = getProductById(validated.id);
      if (!product) {
        return asErrorResult(`Product not found: ${validated.id}`, {
          code: "NOT_FOUND",
          id: validated.id,
        });
      }
      return asTextResult(product);
    }
    case "list_categories": {
      return asTextResult({ categories: listCategories() });
    }
    case "get_inventory_summary": {
      return asTextResult(getInventorySummary());
    }
    case "get_data_source_info": {
      return asTextResult(getDataSourceInfo());
    }
    default:
      return asErrorResult(`Unknown tool: ${name}`, { code: "UNKNOWN_TOOL" });
  }
}

// ---------- Server wiring ----------

const server = new Server(
  {
    name: "product-catalog-mcp",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  logger.debug("tools/list requested");
  return { tools: TOOLS };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};
  const started = Date.now();

  logger.info("tool_call_received", {
    tool: name,
    argKeys: Object.keys(args),
  });

  // Rate limiting (applies to all tool calls, including invalid ones).
  const limit = rateLimiter.check(name);
  if (!limit.allowed) {
    logger.warn("rate_limit_exceeded", {
      tool: name,
      scope: limit.scope,
      retryAfterMs: limit.retryAfterMs,
      resetAt: new Date(limit.resetAt).toISOString(),
    });
    return asErrorResult("Rate limit exceeded. Please retry later.", {
      code: "RATE_LIMITED",
      scope: limit.scope,
      tool: name,
      retryAfterMs: limit.retryAfterMs,
      retryAfterSeconds: Math.ceil(limit.retryAfterMs / 1000),
      resetAt: new Date(limit.resetAt).toISOString(),
      limit: limit.limit,
    });
  }

  try {
    const result = await handleToolCall(name, args);
    logger.info("tool_call_completed", {
      tool: name,
      durationMs: Date.now() - started,
      isError: Boolean(result.isError),
    });
    return result;
  } catch (err) {
    if (err instanceof z.ZodError) {
      logger.warn("tool_call_validation_failed", {
        tool: name,
        durationMs: Date.now() - started,
        issues: err.issues.map((i) => ({ path: i.path, message: i.message })),
      });
      return asErrorResult("Invalid input.", {
        code: "VALIDATION_ERROR",
        issues: formatZodError(err),
      });
    }

    logger.error("tool_call_failed", {
      tool: name,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    });
    return asErrorResult("Internal server error while handling tool call.", {
      code: "INTERNAL_ERROR",
    });
  }
});

// ---------- Lifecycle ----------

async function main() {
  const transport = new StdioServerTransport();
  logger.info("server_starting", {
    pid: process.pid,
    node: process.version,
    dataSource: getDataSourceInfo(),
    rateLimit: rateLimiter.snapshot(),
  });

  await server.connect(transport);
  logger.info("server_connected", { transport: "stdio" });
}

process.on("SIGINT", () => {
  logger.info("server_shutdown", { signal: "SIGINT" });
  process.exit(0);
});

process.on("SIGTERM", () => {
  logger.info("server_shutdown", { signal: "SIGTERM" });
  process.exit(0);
});

process.on("uncaughtException", (err) => {
  logger.error("uncaught_exception", { error: err.message, stack: err.stack });
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.error("unhandled_rejection", {
    error: reason instanceof Error ? reason.message : String(reason),
  });
  process.exit(1);
});

main().catch((err) => {
  logger.error("server_start_failed", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
