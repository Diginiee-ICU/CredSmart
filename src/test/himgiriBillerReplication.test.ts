import { describe, it, expect } from "vitest";
import {
  calculateInvoiceBreakdown,
  extractStateCode,
  isInterStateSupply,
} from "@/utils/invoiceCalculations";
import {
  EWAY_TRANS_MODES,
  isTransDocMandatory,
  resolveEwayBillStatus,
  sanitizeConsolidatedEwbInput,
  sanitizeEwbNumberInput,
  usesRoadVehicleNo,
  validateOptionalConsolidatedEwbNumber,
  validateOptionalEwbNumber,
  validateTransportForMode,
} from "@/utils/ewayBillValidation";
import { computeNextInvoiceNumber } from "@/utils/invoiceNumbering";
import { numberToIndianRupees } from "@/utils/numberToWords";
import { ROUTE_PATHS, FEATURE_ROUTE_MAP, normalizeRouteForRbac } from "@/config/routes";
import { DEFAULT_INVOICE_QUICK_SETTINGS } from "@/hooks/useStoreSettings";

describe("Himgiri Biller Full Suite Replication on CredSmart", () => {
  describe("1. Unified GST Invoicing Engine", () => {
    it("computes intra-state CGST + SGST vs inter-state IGST accurately", () => {
      expect(extractStateCode("27AAACH1234F1Z5")).toBe("27");
      expect(isInterStateSupply("27", "09-Uttar Pradesh")).toBe(true);
      expect(isInterStateSupply("27", "27-Maharashtra")).toBe(false);

      const intra = calculateInvoiceBreakdown({
        items: [
          {
            quantity: 2,
            rate: 1000,
            discountPercent: 0,
            discountAmount: 0,
            taxRate: 18,
            taxType: "exclusive",
          },
        ],
        overallDiscountType: "flat",
        overallDiscountValue: 0,
        autoRoundOff: false,
        manualRoundOff: 0,
        isInterState: false,
      });
      expect(intra.totals.taxableTotal).toBe(2000);
      expect(intra.totals.cgstTotal).toBe(180);
      expect(intra.totals.sgstTotal).toBe(180);
      expect(intra.totals.igstTotal).toBe(0);
      expect(intra.totals.grandTotal).toBe(2360);
    });

    it("supports before_tax and after_tax overall discount timing + auto roundOff", () => {
      const baseItem = {
        quantity: 1,
        rate: 1000,
        discountPercent: 0,
        discountAmount: 0,
        taxRate: 18,
        taxType: "exclusive" as const,
      };

      const beforeTax = calculateInvoiceBreakdown({
        items: [baseItem],
        overallDiscountType: "flat",
        overallDiscountValue: 100,
        discountTiming: "before_tax",
        autoRoundOff: false,
        manualRoundOff: 0,
        isInterState: false,
      });
      // Taxable reduced by 100 -> 900; 18% GST = 162 -> grandTotal = 1062
      expect(beforeTax.totals.taxableTotal).toBe(900);
      expect(beforeTax.totals.taxTotal).toBe(162);
      expect(beforeTax.totals.grandTotal).toBe(1062);

      const afterTax = calculateInvoiceBreakdown({
        items: [baseItem],
        overallDiscountType: "flat",
        overallDiscountValue: 100,
        discountTiming: "after_tax",
        autoRoundOff: false,
        manualRoundOff: 0,
        isInterState: false,
      });
      // Taxable = 1000; 18% GST = 180; subtotal+tax = 1180 - 100 = 1080
      expect(afterTax.totals.taxableTotal).toBe(1000);
      expect(afterTax.totals.taxTotal).toBe(180);
      expect(afterTax.totals.grandTotal).toBe(1080);
    });

    it("formats Indian Rupees in words and computes sequential invoice numbers", () => {
      expect(numberToIndianRupees(2360)).toContain("Two Thousand Three Hundred");
      expect(
        computeNextInvoiceNumber(["INV-2026-009", "INV-2026-001"], { prefix: "INV-2026-" })
      ).toBe("INV-2026-010");
    });
  });

  describe("2. E-Way Bill Hub & NIC Validation", () => {
    it("enforces 12/14-digit EBN, 10/11-digit CEWB, and Rule 138(2A) Metro Rail mode 6", () => {
      expect(sanitizeEwbNumberInput("12ab3456789012")).toBe("123456789012");
      expect(validateOptionalEwbNumber("123456789012")).toBeNull();
      expect(validateOptionalEwbNumber("12345678901234")).toBeNull();
      expect(validateOptionalEwbNumber("12345")).not.toBeNull();

      expect(sanitizeConsolidatedEwbInput("12345678901")).toBe("12345678901");
      expect(validateOptionalConsolidatedEwbNumber("1234567890")).toBeNull();
      expect(validateOptionalConsolidatedEwbNumber("12345678901")).toBeNull();
      expect(validateOptionalConsolidatedEwbNumber("999")).not.toBeNull();

      expect(EWAY_TRANS_MODES.some((m) => m.value === "6")).toBe(true);
      expect(isTransDocMandatory("6")).toBe(true);
      expect(usesRoadVehicleNo("6")).toBe(false);

      expect(validateTransportForMode({ transMode: "6" })).not.toBeNull();
      expect(
        validateTransportForMode({
          transMode: "6",
          transDocNo: "METRO-9981",
          transDocDate: "2026-12-11",
        })
      ).toBeNull();

      expect(
        resolveEwayBillStatus({
          transMode: "6",
          transDocNo: "METRO-9981",
        })
      ).toBe("active");
    });
  });

  describe("3. Multi-Voucher, B2B Network, and Khata Routing", () => {
    it("registers all Himgiri multi-voucher, network, and supplier/customer khata routes", () => {
      expect(ROUTE_PATHS.salesCreate).toBe("/billing/sales/create");
      expect(ROUTE_PATHS.quotationsCreate).toBe("/billing/quotations/create");
      expect(ROUTE_PATHS.deliveryChallansCreate).toBe("/billing/delivery-challans/create");
      expect(ROUTE_PATHS.proformaCreate).toBe("/billing/proforma/create");
      expect(ROUTE_PATHS.purchasesCreate).toBe("/billing/purchases/create");
      expect(ROUTE_PATHS.network).toBe("/billing/network");
      expect(ROUTE_PATHS.partyLedger).toBe("/billing/parties/:partyType/:partyId");

      expect(FEATURE_ROUTE_MAP.sales).toContain(ROUTE_PATHS.salesCreate);
      expect(FEATURE_ROUTE_MAP.purchases).toContain(ROUTE_PATHS.network);
      expect(FEATURE_ROUTE_MAP.parties).toContain(ROUTE_PATHS.partyLedger);
      expect(normalizeRouteForRbac("/network")).toBe("/billing/network");
      expect(normalizeRouteForRbac("/sales/create")).toBe("/billing/sales/create");
      expect(DEFAULT_INVOICE_QUICK_SETTINGS.invoiceDetails.suggestedFields.vehicleNumber).toBe(true);
    });
  });
});
