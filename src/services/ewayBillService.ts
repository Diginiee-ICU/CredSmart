import {
  EwayBillRecord,
  EwayDocType,
  EwayGovernmentJsonPayload,
  EwaySubSupplyType,
  EwayTransMode,
  EwayVehicleHistory,
  EwayVehicleType,
  EwayBillStatus,
} from "@/types/ewayBill";
import type { BusinessDocument, DocumentType } from "@/types/documents";
import type { OrgData } from "@/hooks/useOrganization";
import { apiGet, apiPost } from "@/lib/apiClient";
import { buildEwayBillJsonPayload } from "@/utils/gstExport";
import {
  resolveEwayBillStatus,
  validateOptionalConsolidatedEwbNumber,
  validateOptionalEwbNumber,
  validateTransportForMode,
} from "@/utils/ewayBillValidation";

const EWAY_STORAGE_PREFIX = "credsmart_eway_bills_";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(val?: string | null): boolean {
  return Boolean(val && UUID_RE.test(val.trim()));
}

/**
 * Generates a valid 12-digit E-Way Bill number adhering to NIC standards:
 * 2 digits state code + 2 digits year/month + 8 digits unique sequence.
 */
export function generateEwayBillNumber(stateCode: string = "27"): string {
  const cleanState = stateCode.replace(/\D/g, "").padStart(2, "0").slice(0, 2) || "27";
  const now = new Date();
  const yearDigit = (now.getFullYear() % 10).toString();
  const monthDigit = (now.getMonth() + 1).toString().padStart(2, "0");
  const randomSeq = Math.floor(10000000 + Math.random() * 90000000).toString();
  return `${cleanState}${yearDigit}${monthDigit}${randomSeq}`.slice(0, 12);
}

/**
 * Calculates E-Way Bill validity based on official Indian GST rules:
 * - Regular Cargo (R): 1 day for distance up to 200 km, and 1 additional day for every 200 km thereafter.
 * - Over Dimensional Cargo (ODC / O): 1 day for distance up to 20 km, and 1 additional day for every 20 km thereafter.
 */
export function calculateEwayBillValidity(
  distanceKm: number,
  vehicleType: EwayVehicleType = "R",
  startDate: Date = new Date()
): { validDays: number; expiryDate: Date } {
  const safeDistance = Math.max(1, distanceKm || 1);
  const validDays =
    vehicleType === "O" ? Math.ceil(safeDistance / 20) : Math.ceil(safeDistance / 200);

  const expiry = new Date(startDate);
  expiry.setDate(expiry.getDate() + validDays);
  expiry.setHours(23, 59, 59, 999);

  return { validDays, expiryDate: expiry };
}

/**
 * Intelligent Pin-to-Pin distance heuristic estimation for Indian routes.
 */
export function estimatePincodeDistance(fromPin: string, toPin: string): number {
  const cleanFrom = fromPin.trim().replace(/\D/g, "");
  const cleanTo = toPin.trim().replace(/\D/g, "");

  if (cleanFrom.length !== 6 || cleanTo.length !== 6) return 100;
  if (cleanFrom === cleanTo) return 15;

  const prefixFrom = cleanFrom.slice(0, 2);
  const prefixTo = cleanTo.slice(0, 2);

  if (prefixFrom === prefixTo) {
    const diff = Math.abs(parseInt(cleanFrom, 10) - parseInt(cleanTo, 10));
    return Math.min(280, Math.max(25, Math.round(diff * 0.15)));
  }

  const zoneDiff = Math.abs(parseInt(prefixFrom, 10) - parseInt(prefixTo, 10));
  return Math.min(2400, Math.max(180, zoneDiff * 95 + 120));
}

function mapDocType(docType: DocumentType): EwayDocType {
  if (docType === "delivery_challan") return "CHL";
  if (docType === "credit_note" || docType === "sales_return") return "CNT";
  return "INV";
}

function mapSubSupply(docType: DocumentType): EwaySubSupplyType {
  if (docType === "sales_return" || docType === "credit_note") return "7";
  if (docType === "delivery_challan") return "8";
  return "1";
}

function extractPin(raw?: string | null, fallback = "400001"): string {
  const match = (raw || "").match(/\b([1-9]\d{5})\b/);
  if (match) return match[1];
  const digits = (raw || "").replace(/\D/g, "");
  return digits.length === 6 ? digits : fallback;
}

export function buildDraftFromDocument(
  doc: BusinessDocument,
  org?: OrgData | null
): Omit<EwayBillRecord, "id" | "created_at"> {
  const fromGstin = (org?.gstin || "").trim().toUpperCase();
  const fromStateCode =
    org?.state_code || (/^\d{2}/.test(fromGstin) ? fromGstin.slice(0, 2) : "27");
  const fromPincode =
    doc.transportDetails?.fromPincode ||
    org?.pincode ||
    extractPin(org?.address, "400001");

  const cleanToGstin = (doc.partyGstin || "").trim().toUpperCase();
  const toGstin = cleanToGstin.length >= 15 ? cleanToGstin : "URP";
  const toStateCode = /^\d{2}/.test(cleanToGstin)
    ? cleanToGstin.slice(0, 2)
    : (doc.placeOfSupply || "").slice(0, 2) || fromStateCode;
  const toPincode =
    doc.transportDetails?.toPincode ||
    doc.billingPincode ||
    extractPin(doc.partyAddress, fromPincode);

  const distanceKm =
    doc.transportDetails?.distanceKm || estimatePincodeDistance(fromPincode, toPincode);
  const vehicleType: EwayVehicleType = doc.transportDetails?.vehicleType || "R";
  const { expiryDate } = calculateEwayBillValidity(distanceKm, vehicleType);
  const vehicleNo = (doc.transportDetails?.vehicleNumber || "").replace(/\s+/g, "").toUpperCase();
  const transMode: EwayTransMode = doc.transportDetails?.transMode || "1";
  const transDocNo = doc.transportDetails?.lrNumber?.trim() || undefined;
  const ebn = (doc.transportDetails?.ewayBillNo || "").trim();
  const cewb = (doc.transportDetails?.consolidatedEwayBillNo || "").trim() || undefined;
  const isInterState = doc.igstTotal > 0 || toStateCode !== fromStateCode;

  return {
    organizationId: doc.organizationId,
    ewayBillNo: ebn || `DRAFT-${doc.documentNumber.replace(/[^A-Za-z0-9]/g, "")}`,
    consolidatedEwayBillNo: cewb,
    isPortalVerified: Boolean(ebn),
    ewayBillDate: new Date().toISOString(),
    validUpto: expiryDate.toISOString(),
    status: resolveEwayBillStatus({ transMode, vehicleNo, transDocNo }),
    invoiceId: doc.id,
    docType: mapDocType(doc.docType),
    docNo: doc.documentNumber,
    docDate: doc.docDate,
    supplyType: "O",
    subSupplyType: mapSubSupply(doc.docType),
    subSupplyDesc: doc.docType === "delivery_challan" ? "Challan Supply" : "",
    fromGstin,
    fromTrdName: org?.legal_name || org?.name || "Business Supplier",
    fromAddr1: org?.address || "",
    fromPlace: org?.city || org?.state || "",
    fromPincode,
    fromStateCode,
    toGstin,
    toTrdName: doc.partyName || "Buyer",
    toAddr1: doc.billingAddress || doc.partyAddress || "Customer Address",
    toPlace: (doc.placeOfSupply || "").split("-")[1]?.trim() || "Destination",
    toPincode,
    toStateCode,
    totalValue: Number(doc.taxableTotal || 0),
    cgstValue: Number(doc.cgstTotal || 0),
    sgstValue: Number(doc.sgstTotal || 0),
    igstValue: Number(doc.igstTotal || 0),
    cessValue: 0,
    totInvValue: Number(doc.grandTotal || 0),
    itemList: doc.items.map((it) => {
      const rate = Number(it.taxRate || 18);
      return {
        id: it.id,
        productName: it.productName,
        productDesc: it.productName,
        hsnCode: it.hsn || "9999",
        quantity: Number(it.quantity || 1),
        qtyUnit: (it.unit || "PCS").toUpperCase(),
        taxableAmount: Number(it.taxableAmount || 0),
        cgstRate: isInterState ? 0 : Number((rate / 2).toFixed(2)),
        cgstAmount: Number(it.cgstAmount || 0),
        sgstRate: isInterState ? 0 : Number((rate / 2).toFixed(2)),
        sgstAmount: Number(it.sgstAmount || 0),
        igstRate: isInterState ? rate : 0,
        igstAmount: Number(it.igstAmount || 0),
        cessRate: 0,
      };
    }),
    transMode,
    transDistance: distanceKm,
    transporterId: doc.transportDetails?.transporterId,
    transporterName: doc.transportDetails?.transporterName,
    transDocNo,
    transDocDate: doc.transportDetails?.dispatchDate || doc.docDate,
    vehicleNo: vehicleNo || undefined,
    vehicleType,
  };
}

/**
 * Builds the official Government JSON payload for upload to ewaybillgst.gov.in.
 */
export function buildGovernmentEwayJson(records: EwayBillRecord[]): EwayGovernmentJsonPayload {
  const billLists = records.map((r) => {
    const formatDdmmyyyy = (dateStr?: string) => {
      if (!dateStr) return "";
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      const day = d.getDate().toString().padStart(2, "0");
      const month = (d.getMonth() + 1).toString().padStart(2, "0");
      const year = d.getFullYear();
      return `${day}/${month}/${year}`;
    };

    return {
      userGstin: r.fromGstin,
      supplyType: r.supplyType,
      subSupplyType: r.subSupplyType,
      subSupplyDesc: r.subSupplyDesc,
      docType: r.docType,
      docNo: r.docNo,
      docDate: formatDdmmyyyy(r.docDate),
      fromGstin: r.fromGstin,
      fromTrdName: r.fromTrdName,
      fromAddr1: r.fromAddr1,
      fromPlace: r.fromPlace,
      fromPincode: parseInt((r.fromPincode || "").replace(/\D/g, ""), 10) || 400001,
      actFromStateCode: parseInt((r.fromStateCode || "").replace(/\D/g, ""), 10) || 27,
      fromStateCode: parseInt((r.fromStateCode || "").replace(/\D/g, ""), 10) || 27,
      toGstin: r.toGstin || "URP",
      toTrdName: r.toTrdName,
      toAddr1: r.toAddr1,
      toPlace: r.toPlace,
      toPincode: parseInt((r.toPincode || "").replace(/\D/g, ""), 10) || 400001,
      actToStateCode: parseInt((r.toStateCode || "").replace(/\D/g, ""), 10) || 27,
      toStateCode: parseInt((r.toStateCode || "").replace(/\D/g, ""), 10) || 27,
      totalValue: r.totalValue,
      cgstValue: r.cgstValue,
      sgstValue: r.sgstValue,
      igstValue: r.igstValue,
      cessValue: r.cessValue,
      totInvValue: r.totInvValue,
      transMode: r.transMode,
      transDistance: r.transDistance,
      transporterId: r.transporterId || undefined,
      transporterName: r.transporterName || undefined,
      transDocNo: r.transDocNo || undefined,
      transDocDate: formatDdmmyyyy(r.transDocDate),
      vehicleNo: r.vehicleNo?.replace(/\s/g, "").toUpperCase() || undefined,
      vehicleType: r.vehicleType,
      itemList: r.itemList.map((it, idx) => ({
        itemNo: idx + 1,
        productName: it.productName,
        productDesc: it.productDesc || it.productName,
        hsnCode: parseInt((it.hsnCode || "").replace(/\D/g, ""), 10) || 999999,
        quantity: it.quantity,
        qtyUnit: it.qtyUnit || "PCS",
        cgstRate: it.cgstRate || 0,
        sgstRate: it.sgstRate || 0,
        igstRate: it.igstRate || 0,
        cessRate: it.cessRate || 0,
        taxableAmount: it.taxableAmount,
      })),
    };
  });

  return {
    version: "1.0.0421",
    billLists,
  };
}

export function buildNicJsonFromEwayRecords(records: EwayBillRecord[]) {
  if (records.length === 0) return { version: "1.0.0421" as const, billLists: [] };

  const asDocs: BusinessDocument[] = records.map((r) => ({
    id: r.invoiceId || r.id,
    organizationId: r.organizationId,
    docType:
      r.docType === "CHL"
        ? "delivery_challan"
        : r.docType === "CNT"
        ? "credit_note"
        : "sales_invoice",
    documentNumber: r.docNo,
    partyName: r.toTrdName,
    partyGstin: r.toGstin === "URP" ? "" : r.toGstin,
    partyAddress: r.toAddr1,
    billingAddress: r.toAddr1,
    billingPincode: r.toPincode,
    placeOfSupply: `${r.toStateCode.padStart(2, "0")}-${r.toPlace}`,
    docDate: r.docDate,
    items: r.itemList.map((it, idx) => ({
      id: it.id || `ewb-item-${idx}`,
      productName: it.productName,
      hsn: it.hsnCode,
      quantity: it.quantity,
      unit: it.qtyUnit,
      rate: it.quantity > 0 ? it.taxableAmount / it.quantity : it.taxableAmount,
      discountPercent: 0,
      discountAmount: 0,
      taxRate: it.igstRate > 0 ? it.igstRate : it.cgstRate + it.sgstRate,
      taxableAmount: it.taxableAmount,
      cgstAmount: it.cgstAmount,
      sgstAmount: it.sgstAmount,
      igstAmount: it.igstAmount,
      lineTotal: it.taxableAmount + it.cgstAmount + it.sgstAmount + it.igstAmount,
    })),
    subtotal: r.totalValue,
    discountTotal: 0,
    taxableTotal: r.totalValue,
    cgstTotal: r.cgstValue,
    sgstTotal: r.sgstValue,
    igstTotal: r.igstValue,
    taxTotal: r.cgstValue + r.sgstValue + r.igstValue,
    roundOff: 0,
    grandTotal: r.totInvValue,
    paidAmount: 0,
    balanceDue: r.totInvValue,
    status: r.status === "cancelled" ? "cancelled" : "unpaid",
    transportDetails: {
      vehicleNumber: r.vehicleNo,
      transporterName: r.transporterName,
      transporterId: r.transporterId,
      lrNumber: r.transDocNo,
      dispatchDate: r.transDocDate,
      transMode: r.transMode,
      distanceKm: r.transDistance,
      vehicleType: r.vehicleType,
      fromPincode: r.fromPincode,
      toPincode: r.toPincode,
      ewayBillNo: r.isPortalVerified ? r.ewayBillNo : undefined,
      consolidatedEwayBillNo: r.consolidatedEwayBillNo,
    },
    created_at: r.created_at,
  }));

  const first = records[0];
  return buildEwayBillJsonPayload(
    {
      gstin: first.fromGstin,
      legalName: first.fromTrdName,
      address: first.fromAddr1,
      city: first.fromPlace,
      stateCode: first.fromStateCode,
      pincode: first.fromPincode,
    },
    asDocs
  );
}

export function downloadEwayRecordsJson(records: EwayBillRecord[], filename?: string): number {
  const payload = buildNicJsonFromEwayRecords(records);
  if (payload.billLists.length === 0) return 0;

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download =
    filename ||
    (records.length === 1
      ? `EWayBill_${records[0].docNo.replace(/[^A-Za-z0-9_-]/g, "_")}.json`
      : `EWayBill_Bulk_${new Date().toISOString().split("T")[0]}.json`);
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return payload.billLists.length;
}

function mapDbRowToRecord(row: Record<string, unknown>): EwayBillRecord {
  const itemList = Array.isArray(row.item_list) ? (row.item_list as EwayBillRecord["itemList"]) : [];
  const vehicleHistory = Array.isArray(row.vehicle_history)
    ? (row.vehicle_history as EwayVehicleHistory[])
    : undefined;
  const ewbNo = String(row.eway_bill_number || "");
  return {
    id: String(row.id || ""),
    organizationId: String(row.org_id || row.organization_id || ""),
    ewayBillNo: ewbNo,
    isPortalVerified: !ewbNo.startsWith("DRAFT-"),
    ewayBillDate: String(row.generated_at || row.created_at || new Date().toISOString()),
    validUpto: String(row.valid_upto || new Date().toISOString()),
    status: (row.status as EwayBillStatus) || "active",
    invoiceId: row.invoice_id ? String(row.invoice_id) : undefined,
    docType: (row.doc_type as EwayDocType) || "INV",
    docNo: String(row.doc_no || ""),
    docDate: String(row.doc_date || ""),
    supplyType: (row.supply_type as EwayBillRecord["supplyType"]) || "O",
    subSupplyType: (row.sub_supply_type as EwaySubSupplyType) || "1",
    subSupplyDesc: row.sub_supply_desc ? String(row.sub_supply_desc) : undefined,
    fromGstin: String(row.from_gstin || ""),
    fromTrdName: String(row.from_trd_name || ""),
    fromAddr1: String(row.from_addr1 || ""),
    fromAddr2: row.from_addr2 ? String(row.from_addr2) : undefined,
    fromPlace: String(row.from_place || ""),
    fromPincode: String(row.from_pincode || ""),
    fromStateCode: String(row.from_state_code || "27"),
    toGstin: String(row.to_gstin || "URP"),
    toTrdName: String(row.to_trd_name || ""),
    toAddr1: String(row.to_addr1 || ""),
    toAddr2: row.to_addr2 ? String(row.to_addr2) : undefined,
    toPlace: String(row.to_place || ""),
    toPincode: String(row.to_pincode || ""),
    toStateCode: String(row.to_state_code || "27"),
    totalValue: Number(row.total_value || 0),
    cgstValue: Number(row.cgst_value || 0),
    sgstValue: Number(row.sgst_value || 0),
    igstValue: Number(row.igst_value || 0),
    cessValue: Number(row.cess_value || 0),
    totInvValue: Number(row.tot_inv_value || 0),
    transMode: (row.trans_mode as EwayTransMode) || "1",
    transDistance: Number(row.trans_distance || 0),
    transporterId: row.transporter_id ? String(row.transporter_id) : undefined,
    transporterName: row.transporter_name ? String(row.transporter_name) : undefined,
    transDocNo: row.trans_doc_no ? String(row.trans_doc_no) : undefined,
    transDocDate: row.trans_doc_date ? String(row.trans_doc_date) : undefined,
    vehicleNo: row.vehicle_no ? String(row.vehicle_no) : undefined,
    vehicleType: (row.vehicle_type as EwayVehicleType) || "R",
    consolidatedEwayBillNo: row.consolidated_ewb_no ? String(row.consolidated_ewb_no) : undefined,
    itemList,
    vehicleHistory,
    cancelReason: row.cancel_reason ? String(row.cancel_reason) : undefined,
    cancelRemarks: row.cancel_remark ? String(row.cancel_remark) : undefined,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : undefined,
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

/**
 * Service to manage E-Way Bill persistence, status transitions, and cloud sync.
 */
export const ewayBillService = {
  getEwayBills(orgId: string): EwayBillRecord[] {
    if (!orgId) return [];
    try {
      const raw = localStorage.getItem(EWAY_STORAGE_PREFIX + orgId);
      if (!raw) return [];
      const list: EwayBillRecord[] = JSON.parse(raw);
      const now = Date.now();

      return list.map((b) => {
        if (b.status === "active" && b.validUpto) {
          const expTime = new Date(b.validUpto).getTime();
          if (now > expTime) {
            return { ...b, status: "expired" as EwayBillStatus };
          }
        }
        return b;
      });
    } catch (e) {
      console.error("Error reading eway bills:", e);
      return [];
    }
  },

  async syncEwayBills(orgId: string): Promise<EwayBillRecord[]> {
    const local = this.getEwayBills(orgId);
    if (!orgId || (typeof navigator !== "undefined" && !navigator.onLine)) return local;

    try {
      const res = await apiGet<Record<string, unknown>[]>("/api/eway-bills", {
        org_id: orgId,
      });
      if (res.data && Array.isArray(res.data)) {
        const cloud = res.data.map(mapDbRowToRecord);
        const byId = new Map<string, EwayBillRecord>();
        for (const r of local) byId.set(r.id, r);
        for (const r of cloud) byId.set(r.id, r);
        const merged = Array.from(byId.values()).sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        try {
          localStorage.setItem(EWAY_STORAGE_PREFIX + orgId, JSON.stringify(merged));
        } catch {
          // ignore storage quota
        }
        return this.getEwayBills(orgId);
      }
    } catch {
      // keep local cache on network error
    }
    return local;
  },

  getEwayBillById(orgId: string, idOrNo: string): EwayBillRecord | null {
    const list = this.getEwayBills(orgId);
    return list.find((b) => b.id === idOrNo || b.ewayBillNo === idOrNo) || null;
  },

  async saveEwayBill(record: EwayBillRecord): Promise<EwayBillRecord> {
    if (record.isPortalVerified) {
      const ebnErr = validateOptionalEwbNumber(record.ewayBillNo);
      if (ebnErr) throw new Error(ebnErr);
    }
    const cewbErr = validateOptionalConsolidatedEwbNumber(record.consolidatedEwayBillNo);
    if (cewbErr) throw new Error(cewbErr);

    const modeErr = validateTransportForMode({
      transMode: record.transMode,
      transDocNo: record.transDocNo,
      transDocDate: record.transDocDate || record.docDate,
      contextLabel: record.docNo,
    });
    if (modeErr) throw new Error(modeErr);

    const orgId = record.organizationId;
    const current = this.getEwayBills(orgId);
    const stableId = isUuid(record.id)
      ? record.id
      : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : record.id;

    const updatedRecord: EwayBillRecord = {
      ...record,
      id: stableId,
      updated_at: new Date().toISOString(),
    };

    const index = current.findIndex(
      (b) => b.id === updatedRecord.id || (b.ewayBillNo && b.ewayBillNo === updatedRecord.ewayBillNo)
    );
    const nextList =
      index >= 0
        ? current.map((b, i) => (i === index ? updatedRecord : b))
        : [updatedRecord, ...current];

    try {
      localStorage.setItem(EWAY_STORAGE_PREFIX + orgId, JSON.stringify(nextList));
    } catch {
      // ignore storage quota
    }

    if (typeof navigator === "undefined" || navigator.onLine) {
      // Persist to eway_bills table via Express API
      if (isUuid(orgId) && isUuid(updatedRecord.id)) {
        try {
          await apiPost("/api/eway-bills", {
            id: updatedRecord.id,
            org_id: orgId,
            organization_id: orgId,
            invoice_id: isUuid(updatedRecord.invoiceId) ? updatedRecord.invoiceId : null,
            eway_bill_number: updatedRecord.ewayBillNo,
            generated_at: updatedRecord.ewayBillDate || updatedRecord.created_at,
            valid_upto: updatedRecord.validUpto,
            status: updatedRecord.status,
            supply_type: updatedRecord.supplyType,
            sub_supply_type: updatedRecord.subSupplyType,
            sub_supply_desc: updatedRecord.subSupplyDesc || "",
            doc_type: updatedRecord.docType,
            doc_no: updatedRecord.docNo,
            doc_date: updatedRecord.docDate,
            from_gstin: updatedRecord.fromGstin,
            from_trd_name: updatedRecord.fromTrdName,
            from_addr1: updatedRecord.fromAddr1,
            from_addr2: updatedRecord.fromAddr2 || "",
            from_place: updatedRecord.fromPlace,
            from_pincode: updatedRecord.fromPincode,
            from_state_code: updatedRecord.fromStateCode,
            to_gstin: updatedRecord.toGstin,
            to_trd_name: updatedRecord.toTrdName,
            to_addr1: updatedRecord.toAddr1,
            to_addr2: updatedRecord.toAddr2 || "",
            to_place: updatedRecord.toPlace,
            to_pincode: updatedRecord.toPincode,
            to_state_code: updatedRecord.toStateCode,
            total_value: updatedRecord.totalValue,
            cgst_value: updatedRecord.cgstValue,
            sgst_value: updatedRecord.sgstValue,
            igst_value: updatedRecord.igstValue,
            cess_value: updatedRecord.cessValue,
            tot_inv_value: updatedRecord.totInvValue,
            trans_mode: updatedRecord.transMode,
            trans_distance: updatedRecord.transDistance,
            transporter_id: updatedRecord.transporterId || "",
            transporter_name: updatedRecord.transporterName || "",
            trans_doc_no: updatedRecord.transDocNo || "",
            trans_doc_date: updatedRecord.transDocDate || "",
            vehicle_no: updatedRecord.vehicleNo || "",
            vehicle_type: updatedRecord.vehicleType,
            consolidated_ewb_no: updatedRecord.consolidatedEwayBillNo || "",
            item_list: updatedRecord.itemList,
            vehicle_history: updatedRecord.vehicleHistory || [],
            cancel_reason: updatedRecord.cancelReason || "",
            cancel_remark: updatedRecord.cancelRemarks || "",
            cancelled_at: updatedRecord.cancelledAt || null,
          });
        } catch (dbErr) {
          console.warn("Could not sync eway bill to /api/eway-bills:", dbErr);
        }
      }

      // Sync reference back to unified documents table via Express API
      if (
        updatedRecord.invoiceId &&
        !updatedRecord.invoiceId.startsWith("offline_") &&
        isUuid(updatedRecord.invoiceId)
      ) {
        try {
          await apiPost("/documents/eway-sync", {
            org_id: orgId,
            invoice_id: updatedRecord.invoiceId,
            reference_number: updatedRecord.isPortalVerified ? updatedRecord.ewayBillNo : "",
            billing_pincode: updatedRecord.toPincode,
            transport_details: {
              vehicleNumber: updatedRecord.vehicleNo,
              transporterName: updatedRecord.transporterName,
              transporterId: updatedRecord.transporterId,
              lrNumber: updatedRecord.transDocNo,
              dispatchDate: updatedRecord.transDocDate,
              transMode: updatedRecord.transMode,
              distanceKm: updatedRecord.transDistance,
              vehicleType: updatedRecord.vehicleType,
              fromPincode: updatedRecord.fromPincode,
              toPincode: updatedRecord.toPincode,
              ewayBillNo: updatedRecord.isPortalVerified ? updatedRecord.ewayBillNo : undefined,
              consolidatedEwayBillNo: updatedRecord.consolidatedEwayBillNo,
            },
          });
        } catch (docErr) {
          console.warn("Could not sync eway bill reference to documents:", docErr);
        }
      }
    }

    return updatedRecord;
  },

  async updatePartB(
    orgId: string,
    billId: string,
    params: {
      ewayBillNo?: string;
      consolidatedEwayBillNo?: string;
      vehicleNo?: string;
      fromPlace: string;
      fromState: string;
      transMode: EwayTransMode;
      transDocNo?: string;
      transDocDate?: string;
      reasonCode: string;
      reasonRemarks?: string;
    }
  ): Promise<EwayBillRecord> {
    const bill = this.getEwayBills(orgId).find((b) => b.id === billId);
    if (!bill) throw new Error("e-Way Bill record not found");

    const cleanEbn = params.ewayBillNo?.trim();
    const ebnErr = validateOptionalEwbNumber(cleanEbn);
    if (ebnErr) throw new Error(ebnErr);

    const cleanCewb = params.consolidatedEwayBillNo?.trim();
    const cewbErr = validateOptionalConsolidatedEwbNumber(cleanCewb);
    if (cewbErr) throw new Error(cewbErr);

    const cleanVehicle = (params.vehicleNo || "").replace(/\s+/g, "").toUpperCase();
    const nextTransDocNo =
      params.transDocNo !== undefined ? params.transDocNo.trim() || undefined : bill.transDocNo;
    const nextTransDocDate = params.transDocDate ?? bill.transDocDate ?? bill.docDate;

    const modeErr = validateTransportForMode({
      transMode: params.transMode,
      transDocNo: nextTransDocNo,
      transDocDate: nextTransDocDate,
      contextLabel: bill.docNo,
    });
    if (modeErr) throw new Error(modeErr);

    const historyEntry: EwayVehicleHistory = {
      vehicleNo: cleanVehicle || nextTransDocNo || "",
      fromPlace: params.fromPlace,
      fromState: params.fromState,
      transMode: params.transMode,
      transDocNo: nextTransDocNo,
      transDocDate: nextTransDocDate,
      reasonCode: params.reasonCode,
      reasonRemarks: params.reasonRemarks,
      updatedAt: new Date().toISOString(),
    };

    const nextVehicleNo = cleanVehicle || bill.vehicleNo;
    const updated: EwayBillRecord = {
      ...bill,
      ewayBillNo: cleanEbn || bill.ewayBillNo,
      consolidatedEwayBillNo:
        params.consolidatedEwayBillNo !== undefined
          ? cleanCewb || undefined
          : bill.consolidatedEwayBillNo,
      isPortalVerified: cleanEbn ? true : bill.isPortalVerified,
      vehicleNo: nextVehicleNo,
      transMode: params.transMode,
      transDocNo: nextTransDocNo,
      transDocDate: nextTransDocDate,
      status: resolveEwayBillStatus({
        transMode: params.transMode,
        vehicleNo: nextVehicleNo,
        transDocNo: nextTransDocNo,
      }),
      vehicleHistory:
        cleanVehicle || nextTransDocNo
          ? [historyEntry, ...(bill.vehicleHistory || [])]
          : bill.vehicleHistory,
    };

    return this.saveEwayBill(updated);
  },

  async updatePartBVehicle(
    orgId: string,
    billId: string,
    params: {
      vehicleNo: string;
      fromPlace: string;
      fromState: string;
      transMode: EwayTransMode;
      transDocNo?: string;
      transDocDate?: string;
      reasonCode: string;
      reasonRemarks?: string;
    }
  ): Promise<EwayBillRecord> {
    return this.updatePartB(orgId, billId, params);
  },

  async cancelEwayBill(
    orgId: string,
    billId: string,
    reason: string,
    remarks?: string
  ): Promise<EwayBillRecord> {
    const bill = this.getEwayBillById(orgId, billId);
    if (!bill) throw new Error("E-Way Bill not found");

    return this.saveEwayBill({
      ...bill,
      status: "cancelled",
      cancelReason: reason,
      cancelRemarks: remarks,
      cancelledAt: new Date().toISOString(),
    });
  },

  async extendValidity(
    orgId: string,
    billId: string,
    extraKm: number,
    reason: string
  ): Promise<EwayBillRecord> {
    const bill = this.getEwayBillById(orgId, billId);
    if (!bill) throw new Error("E-Way Bill not found");

    const safeExtra = Math.max(1, extraKm);
    const extraDays =
      bill.vehicleType === "O" ? Math.ceil(safeExtra / 20) : Math.ceil(safeExtra / 200);
    const exp = new Date(bill.validUpto || Date.now());
    exp.setDate(exp.getDate() + extraDays);

    return this.saveEwayBill({
      ...bill,
      transDistance: bill.transDistance + safeExtra,
      validUpto: exp.toISOString(),
      status: resolveEwayBillStatus({
        transMode: bill.transMode,
        vehicleNo: bill.vehicleNo,
        transDocNo: bill.transDocNo,
      }),
      subSupplyDesc: `${bill.subSupplyDesc || ""} [Extended: ${reason}]`.trim(),
    });
  },
};
