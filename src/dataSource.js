import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveDataFile() {
  const envPath = process.env.PRODUCT_DATA_FILE;
  if (envPath && envPath.trim()) {
    return path.resolve(envPath.trim());
  }

  // Prefer data/ next to the running process (works for dist deployments),
  // then fall back to the source-layout location (../data/products.json).
  const cwdCandidate = path.resolve(process.cwd(), "data", "products.json");
  if (fs.existsSync(cwdCandidate)) return cwdCandidate;

  const sourceCandidate = path.resolve(__dirname, "..", "data", "products.json");
  if (fs.existsSync(sourceCandidate)) return sourceCandidate;

  // Default to cwd-based path so error messages are predictable.
  return cwdCandidate;
}

const DATA_FILE = resolveDataFile();

let cache = null;
let cacheMtimeMs = null;

function loadProducts() {
  const stat = fs.statSync(DATA_FILE);
  if (cache && cacheMtimeMs === stat.mtimeMs) return cache;

  const raw = fs.readFileSync(DATA_FILE, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Product data file must contain a JSON array.");
  }

  // Basic record-shape validation to fail fast on corrupt data.
  for (const [i, record] of parsed.entries()) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error(`Invalid product record at index ${i}: expected an object.`);
    }
    if (typeof record.id !== "string" || !record.id.trim()) {
      throw new Error(`Invalid product record at index ${i}: missing string "id".`);
    }
  }

  cache = parsed;
  cacheMtimeMs = stat.mtimeMs;
  return cache;
}

function normalize(str) {
  return String(str).trim().toLowerCase();
}

export function listProducts({
  query,
  category,
  status,
  minPrice,
  maxPrice,
  inStockOnly = false,
  limit = 10,
  offset = 0,
  sortBy = "updatedAt",
  sortOrder = "desc",
}) {
  const products = loadProducts();
  let results = products.slice();

  if (query) {
    const q = normalize(query);
    results = results.filter((p) => {
      const haystack = [p.id, p.sku, p.name, p.category, p.supplier, p.status]
        .filter(Boolean)
        .map(normalize)
        .join(" ");
      return haystack.includes(q);
    });
  }

  if (category) {
    const c = normalize(category);
    results = results.filter((p) => normalize(p.category) === c);
  }

  if (status) {
    const s = normalize(status);
    results = results.filter((p) => normalize(p.status) === s);
  }

  if (typeof minPrice === "number") {
    results = results.filter((p) => Number(p.price) >= minPrice);
  }

  if (typeof maxPrice === "number") {
    results = results.filter((p) => Number(p.price) <= maxPrice);
  }

  if (inStockOnly) {
    results = results.filter((p) => Number(p.stock) > 0 && p.status === "active");
  }

  const direction = sortOrder === "asc" ? 1 : -1;
  results.sort((a, b) => {
    const av = a[sortBy];
    const bv = b[sortBy];
    if (av === bv) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === "number" && typeof bv === "number") {
      return (av - bv) * direction;
    }
    return String(av).localeCompare(String(bv)) * direction;
  });

  const total = results.length;
  const paged = results.slice(offset, offset + limit);

  return {
    total,
    count: paged.length,
    offset,
    limit,
    hasMore: offset + paged.length < total,
    items: paged,
  };
}

export function getProductById(id) {
  const products = loadProducts();
  const needle = normalize(id);
  return products.find((p) => normalize(p.id) === needle) ?? null;
}

export function listCategories() {
  const products = loadProducts();
  const counts = new Map();
  for (const p of products) {
    const cat = p.category ?? "uncategorized";
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => a.category.localeCompare(b.category));
}

export function getInventorySummary() {
  const products = loadProducts();
  const summary = {
    totalProducts: products.length,
    activeProducts: 0,
    outOfStockProducts: 0,
    discontinuedProducts: 0,
    totalUnitsInStock: 0,
    inventoryValueUSD: 0,
    categories: {},
  };

  for (const p of products) {
    if (p.status === "active") summary.activeProducts += 1;
    if (p.status === "out_of_stock") summary.outOfStockProducts += 1;
    if (p.status === "discontinued") summary.discontinuedProducts += 1;
    const stock = Number(p.stock) || 0;
    const price = Number(p.price) || 0;
    summary.totalUnitsInStock += stock;
    summary.inventoryValueUSD += stock * price;

    const cat = p.category ?? "uncategorized";
    if (!summary.categories[cat]) {
      summary.categories[cat] = { count: 0, unitsInStock: 0, inventoryValueUSD: 0 };
    }
    summary.categories[cat].count += 1;
    summary.categories[cat].unitsInStock += stock;
    summary.categories[cat].inventoryValueUSD += stock * price;
  }

  summary.inventoryValueUSD = Math.round(summary.inventoryValueUSD * 100) / 100;
  for (const cat of Object.keys(summary.categories)) {
    summary.categories[cat].inventoryValueUSD =
      Math.round(summary.categories[cat].inventoryValueUSD * 100) / 100;
  }

  return summary;
}

export function getDataSourceInfo() {
  const products = loadProducts();
  return {
    source: "local-json",
    file: path.relative(process.cwd(), DATA_FILE) || DATA_FILE,
    recordCount: products.length,
    readOnly: true,
    notes:
      "Demo data source. In production this module would be replaced with a connector to Google Sheets, a SQL database, or a booking calendar API.",
  };
}
