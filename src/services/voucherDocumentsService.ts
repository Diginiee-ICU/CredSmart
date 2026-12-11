import { apiDelete, apiGet, apiPost } from "@/lib/apiClient";
import { documentsService } from "@/services/documentsService";
import { computeNextInvoiceNumber, type NextInvoiceNumberOptions } from "@/utils/invoiceNumbering";
import type {
  BusinessDocument,
  DocumentMetrics,
  DocumentStatus,
  DocumentType,
  PurchaseDocumentType,
  SalesDocumentType,
} from "@/types/documents";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(val?: string | null): boolean {
  return Boolean(val && UUID_RE.test(val.trim()));
}

function mapUnifiedDbRowToDocument(row: Record<string, unknown>): BusinessDocument {
  const rawItems = Array.isArray(row.document_items)
    ? (row.document_items as Record<string, unknown>[])
    : [];
  const partySnap = (row.party_snapshot as Record<string, unknown>) || {};
  const transport = (row.transport_details as BusinessDocument["transportDetails"]) || undefined;
  return {
    id: String(row.id || ""),
    organizationId: String(row.org_id || row.organization_id || ""),
    docType: (row.doc_type as DocumentType) || "sales_invoice",
    defaultTaxType: (row.default_tax_type as "exclusive" | "inclusive") || "exclusive",
    documentNumber: String(row.document_number || ""),
    referenceNumber: row.reference_number ? String(row.reference_number) : undefined,
    originalInvoiceNumber: row.original_invoice_number
      ? String(row.original_invoice_number)
      : undefined,
    originalInvoiceDate: row.original_invoice_date
      ? String(row.original_invoice_date)
      : undefined,
    returnReason: row.return_reason ? String(row.return_reason) : undefined,
    partyType:
      row.party_type === "supplier" || partySnap.partyType === "supplier"
        ? "supplier"
        : "customer",
    partyId: row.party_id ? String(row.party_id) : undefined,
    partyName: String(row.party_name || partySnap.name || "Walk-in Party"),
    partyPhone: String(partySnap.phone || ""),
    partyEmail: String(partySnap.email || ""),
    partyGstin: String(row.party_gstin || partySnap.gstin || ""),
    partyAddress: String(partySnap.address || ""),
    billingAddress: String(row.billing_address || partySnap.address || ""),
    billingPincode: String(row.billing_pincode || partySnap.pincode || ""),
    placeOfSupply: row.place_of_supply ? String(row.place_of_supply) : undefined,
    docDate: String(row.doc_date || new Date().toISOString().split("T")[0]),
    dueDate: row.due_date ? String(row.due_date) : undefined,
    paymentTerms: row.payment_terms ? String(row.payment_terms) : undefined,
    paymentMethod: row.payment_mode ? String(row.payment_mode) : undefined,
    items: rawItems.map((it) => ({
      id: String(it.id || `item_${Math.random().toString(36).slice(2, 8)}`),
      productId: it.product_id ? String(it.product_id) : undefined,
      productName: String(it.product_name || ""),
      hsn: it.hsn ? String(it.hsn) : undefined,
      quantity: Number(it.quantity || 1),
      unit: String(it.unit || "PCS"),
      rate: Number(it.rate || 0),
      taxType: (it.tax_type as "exclusive" | "inclusive") || "exclusive",
      discountPercent: Number(it.discount_percent || 0),
      discountAmount: Number(it.discount_amount || 0),
      taxRate: Number(it.tax_rate || 0),
      taxableAmount: Number(it.taxable_amount || 0),
      cgstAmount: Number(it.cgst_amount || 0),
      sgstAmount: Number(it.sgst_amount || 0),
      igstAmount: Number(it.igst_amount || 0),
      lineTotal: Number(it.line_total || 0),
    })),
    subtotal: Number(row.subtotal || 0),
    discountTotal: Number(row.discount_total || 0),
    taxableTotal: Number(row.taxable_total || 0),
    cgstTotal: Number(row.cgst_total || 0),
    sgstTotal: Number(row.sgst_total || 0),
    igstTotal: Number(row.igst_total || 0),
    taxTotal: Number(row.tax_total || 0),
    roundOff: Number(row.round_off || 0),
    grandTotal: Number(row.grand_total || 0),
    paidAmount: Number(row.paid_amount || 0),
    balanceDue: Number(row.balance_due || 0),
    status: (row.status as DocumentStatus) || "unpaid",
    notes: row.notes ? String(row.notes) : "",
    terms: row.terms ? String(row.terms) : "",
    transportDetails: transport,
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

const SALES_TYPES: SalesDocumentType[] = [
  "sales_invoice",
  "quotation",
  "payment_in",
  "sales_return",
  "credit_note",
  "delivery_challan",
  "proforma_invoice",
];

const PURCHASE_TYPES: PurchaseDocumentType[] = [
  "purchase_invoice",
  "payment_out",
  "purchase_return",
  "debit_note",
  "purchase_order",
];

/**
 * Unified Multi-Voucher service bridging Express /api/documents and local documentsService.
 */
export const voucherDocumentsService = {
  async listDocuments(orgId: string, docTypes?: DocumentType[]): Promise<BusinessDocument[]> {
    if (!orgId) return [];
    const results: BusinessDocument[] = [];
    const seen = new Set<string>();

    if (typeof navigator === "undefined" || navigator.onLine) {
      try {
        const res = await apiGet<Record<string, unknown>[]>("/documents", {
          org_id: orgId,
          ...(docTypes && docTypes.length > 0 ? { doc_types: docTypes.join(",") } : {}),
        });
        if (Array.isArray(res.data)) {
          for (const row of res.data) {
            const mapped = mapUnifiedDbRowToDocument(row);
            results.push(mapped);
            seen.add(`${mapped.docType}:${mapped.documentNumber}`);
          }
        }
      } catch {
        // fallback to existing local/domain fetches
      }
    }

    const targetTypes: DocumentType[] =
      docTypes && docTypes.length > 0 ? docTypes : [...SALES_TYPES, ...PURCHASE_TYPES];

    for (const dt of targetTypes) {
      const batch = (SALES_TYPES as string[]).includes(dt)
        ? await documentsService.fetchSalesDocuments(orgId, dt as SalesDocumentType)
        : await documentsService.fetchPurchaseDocuments(orgId, dt as PurchaseDocumentType);
      for (const d of batch) {
        const key = `${d.docType}:${d.documentNumber}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push(d);
        }
      }
    }

    return results.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  },

  async peekNextNumber(
    orgId: string,
    docType: DocumentType,
    options?: NextInvoiceNumberOptions & { extraSavedNumbers?: string[] }
  ): Promise<string> {
    if (!orgId) {
      return computeNextInvoiceNumber(options?.extraSavedNumbers || [], options);
    }
    try {
      const existing = await this.listDocuments(orgId, [docType]);
      const savedNumbers = [
        ...(options?.extraSavedNumbers || []),
        ...existing.map((d) => d.documentNumber),
      ];
      return computeNextInvoiceNumber(savedNumbers, options);
    } catch {
      const local = documentsService.getLocalDocuments(orgId, docType).map((d) => d.documentNumber);
      return computeNextInvoiceNumber(
        [...(options?.extraSavedNumbers || []), ...local],
        options
      );
    }
  },

  async nextNumber(orgId: string, docType: DocumentType): Promise<string> {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      const existing = documentsService.getLocalDocuments(orgId, docType).map((d) => d.documentNumber);
      return computeNextInvoiceNumber(existing);
    }
    try {
      const res = await apiPost<{ documentNumber?: string; number?: string }>(
        "/documents/next-number",
        { org_id: orgId, doc_type: docType }
      );
      const next = res.data?.documentNumber || res.data?.number;
      if (next) return String(next);
    } catch {
      // fallback
    }
    return this.peekNextNumber(orgId, docType);
  },

  async saveDocument(
    rawDoc: BusinessDocument | (Omit<BusinessDocument, "id"> & { id?: string }),
    userId?: string
  ): Promise<BusinessDocument> {
    const saved = await documentsService.saveDocument(rawDoc, userId);

    // Also persist full unified voucher + items snapshot to Express /api/documents
    if (
      (typeof navigator === "undefined" || navigator.onLine) &&
      isUuid(saved.organizationId)
    ) {
      try {
        await apiPost("/documents", {
          id: isUuid(saved.id) ? saved.id : undefined,
          org_id: saved.organizationId,
          doc_type: saved.docType,
          document_number: saved.documentNumber,
          reference_number: saved.referenceNumber || "",
          original_invoice_number: saved.originalInvoiceNumber || "",
          party_type:
            saved.partyType ||
            ((PURCHASE_TYPES as string[]).includes(saved.docType) ? "supplier" : "customer"),
          party_id: isUuid(saved.partyId) ? saved.partyId : null,
          party_name: saved.partyName,
          party_gstin: saved.partyGstin || "",
          party_snapshot: {
            name: saved.partyName,
            phone: saved.partyPhone || "",
            email: saved.partyEmail || "",
            gstin: saved.partyGstin || "",
            address: saved.partyAddress || "",
            pincode: saved.billingPincode || "",
            partyType: saved.partyType,
          },
          billing_address: saved.billingAddress || saved.partyAddress || "",
          billing_pincode: saved.billingPincode || "",
          place_of_supply: saved.placeOfSupply || "",
          doc_date: saved.docDate,
          due_date: saved.dueDate || null,
          payment_terms: saved.paymentTerms || "",
          default_tax_type: saved.defaultTaxType || "exclusive",
          subtotal: saved.subtotal,
          discount_total: saved.discountTotal,
          taxable_total: saved.taxableTotal,
          cgst_total: saved.cgstTotal,
          sgst_total: saved.sgstTotal,
          igst_total: saved.igstTotal,
          tax_total: saved.taxTotal,
          round_off: saved.roundOff,
          grand_total: saved.grandTotal,
          paid_amount: saved.paidAmount,
          balance_due: saved.balanceDue,
          status: saved.status,
          payment_mode: saved.paymentMethod || "",
          notes: saved.notes || "",
          terms: saved.terms || "",
          transport_details: saved.transportDetails || {},
          items: saved.items.map((it) => ({
            product_id: isUuid(it.productId) ? it.productId : null,
            product_name: it.productName,
            hsn: it.hsn || "",
            quantity: it.quantity,
            unit: it.unit || "PCS",
            rate: it.rate,
            tax_type: it.taxType || "exclusive",
            discount_percent: it.discountPercent || 0,
            discount_amount: it.discountAmount || 0,
            tax_rate: it.taxRate || 0,
            taxable_amount: it.taxableAmount || 0,
            cgst_amount: it.cgstAmount || 0,
            sgst_amount: it.sgstAmount || 0,
            igst_amount: it.igstAmount || 0,
            line_total: it.lineTotal || 0,
          })),
        });
      } catch {
        // non-blocking unified mirror sync
      }
    }

    return saved;
  },

  async deleteDocument(orgId: string, docType: DocumentType, docId: string): Promise<void> {
    await documentsService.deleteDocument(orgId, docType, docId);
    if (isUuid(docId) && (typeof navigator === "undefined" || navigator.onLine)) {
      try {
        await apiDelete(`/documents/${docId}?org_id=${encodeURIComponent(orgId)}`);
      } catch {
        // ignore if already removed or only stored in domain table
      }
    }
  },

  computeMetrics(docs: BusinessDocument[]): DocumentMetrics {
    return documentsService.calculateMetrics(docs);
  },
};
