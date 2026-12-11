import { productsApi } from "@/services/productsApi";
import { supabase } from "@/integrations/supabase/client";

export type ProductItemKind = "general" | "service" | "component" | "raw_material" | "finished" | "assembly";

export const PRODUCT_ITEM_KIND_LABELS: Record<ProductItemKind, string> = {
  general: "Product",
  service: "Service",
  component: "Component",
  raw_material: "Raw Material",
  finished: "Finished Goods",
  assembly: "Assembly",
};

export function resolveProductItemKind(
  product?: Partial<Pick<ProductRecord, "item_kind" | "category" | "is_service">> | null
): ProductItemKind {
  if (product?.is_service) return "service";
  if (product?.item_kind) return product.item_kind;
  const cat = (product?.category || "").trim().toLowerCase();
  if (cat === "services" || cat === "service") return "service";
  if (cat.includes("component") || cat.includes("spare") || cat.includes("fitting")) return "component";
  if (cat.includes("raw")) return "raw_material";
  return "general";
}

export interface ProductRecord {
  id: string;
  org_id: string;
  name: string;
  sku: string;
  barcode: string;
  hsn_code: string;
  category: string;
  description?: string;
  item_kind?: ProductItemKind;
  is_service?: boolean;
  unit: string;
  alt_unit?: string | null;
  alt_unit_conversion?: number | null;
  purchase_price: number;
  selling_price: number;
  wholesale_price?: number;
  mrp: number;
  gst_rate: number;
  stock_quantity: number;
  low_stock_alert: number;
  image_url?: string;
  is_active: boolean;
  created_at?: string;
}

function mapProductRow(row: any): ProductRecord {
  const batches = Array.isArray(row.product_batches) ? row.product_batches : [];
  const batchStock = batches.reduce(
    (sum: number, b: any) => sum + Number(b.stock ?? b.quantity ?? b.current_stock ?? 0),
    0
  );
  const directStock = Number(row.stock_quantity ?? 0);
  const stockQty = batchStock > 0 ? batchStock : directStock;

  return {
    id: row.id,
    org_id: row.org_id || row.organization_id || "",
    name: row.name || "",
    sku: row.sku || "",
    barcode: row.barcode || "",
    hsn_code: row.hsn_code || "",
    category: row.category || "General",
    description: row.description || "",
    item_kind: row.is_service ? "service" : row.item_kind || resolveProductItemKind(row),
    is_service: Boolean(row.is_service),
    unit: (row.unit || "PCS").toUpperCase(),
    alt_unit: row.alt_unit || null,
    alt_unit_conversion: row.alt_unit_conversion != null ? Number(row.alt_unit_conversion) : null,
    purchase_price: Number(row.purchase_price ?? batches[0]?.cost_price ?? 0),
    selling_price: Number(row.selling_price ?? batches[0]?.mrp ?? 0),
    wholesale_price: Number(row.wholesale_price ?? 0),
    mrp: Number(row.mrp ?? batches[0]?.mrp ?? row.selling_price ?? 0),
    gst_rate: Number(row.gst_rate ?? 0),
    stock_quantity: stockQty,
    low_stock_alert: Number(row.low_stock_alert ?? 5),
    image_url: row.image_url || "",
    is_active: row.is_active !== false,
    created_at: row.created_at,
  };
}

export const productsService = {
  async list(orgId: string): Promise<ProductRecord[]> {
    if (!orgId) return [];
    const { data, error } = await productsApi.getProducts(orgId);
    if (error) throw new Error(error.message);
    return (data || [])
      .filter((p: any) => p.is_active !== false)
      .map(mapProductRow);
  },

  async create(
    orgId: string,
    input: Partial<ProductRecord> & { name: string }
  ): Promise<ProductRecord> {
    const isService = Boolean(input.is_service || input.item_kind === "service");
    const stockQty = isService ? 0 : Number(input.stock_quantity || 0);
    const { data, error } = await productsApi.createProduct(
      {
        organization_id: orgId,
        name: input.name.trim(),
        sku: input.sku || `SKU-${Date.now().toString(36).toUpperCase()}`,
        barcode: input.barcode || "",
        description: input.description || "",
        category: input.category || (isService ? "Services" : "General"),
        unit: (input.unit || "PCS").toUpperCase(),
        purchase_price: Number(input.purchase_price || 0),
        selling_price: Number(input.selling_price || 0),
        mrp: Number(input.mrp || input.selling_price || 0),
        gst_rate: Number(input.gst_rate ?? 18),
        hsn_code: input.hsn_code || "",
        is_service: isService,
        track_inventory: !isService,
        low_stock_alert: Number(input.low_stock_alert ?? 5),
        image_url: input.image_url || "",
        stock_quantity: stockQty,
        alt_unit: input.alt_unit || null,
        alt_unit_conversion: input.alt_unit_conversion ?? null,
        item_kind: input.item_kind || (isService ? "service" : "general"),
        wholesale_price: Number(input.wholesale_price || 0),
        is_active: true,
      },
      orgId
    );
    if (error || !data) throw new Error(error?.message || "Failed to create product");

    if (!isService && stockQty > 0 && data.id) {
      await productsApi
        .createBatch(
          {
            product_id: data.id,
            batch_number: "BATCH-01",
            cost_price: Number(input.purchase_price || 0),
            mrp: Number(input.selling_price || input.mrp || 0),
            stock: stockQty,
          },
          orgId
        )
        .catch(() => {});
    }

    return mapProductRow({ ...data, stock_quantity: stockQty });
  },

  async update(orgId: string, id: string, patch: Partial<ProductRecord>): Promise<ProductRecord> {
    const { data, error } = await productsApi.updateProduct(id, patch, orgId);
    if (error || !data) throw new Error(error?.message || "Failed to update product");
    return mapProductRow(data);
  },

  async delete(orgId: string, id: string): Promise<void> {
    if (!orgId || !id) return;
    const { error } = await productsApi.deleteProduct(id, orgId);
    if (error) {
      await productsApi.updateProduct(id, { is_active: false }, orgId);
    }
  },

  async adjustStock(orgId: string, productId: string, delta: number): Promise<number> {
    const { data, error } = await supabase.rpc("adjust_product_stock", {
      p_org_id: orgId,
      p_product_id: productId,
      p_delta: delta,
    });
    if (error) return 0;
    return Number(data || 0);
  },
};
