export interface InvoiceCalculationItemInput {
  quantity: number;
  rate: number;
  discountPercent: number;
  discountAmount: number;
  taxRate: number;
  /** "exclusive" (Without Tax, default) or "inclusive" (With Tax) */
  taxType?: "exclusive" | "inclusive";
  altQty?: number;
  altUnit?: string;
  altUnitConversion?: number;
}

export interface InvoiceCalculationInput {
  items: InvoiceCalculationItemInput[];
  /** Default tax type for items if item.taxType is not specified */
  defaultTaxType?: "exclusive" | "inclusive";
  overallDiscountType: "flat" | "percent";
  overallDiscountValue: number;
  discountTiming?: "before_tax" | "after_tax";
  showAdditionalCharges?: boolean;
  additionalChargesAmount?: number;
  autoRoundOff: boolean;
  manualRoundOff: number;
  isInterState: boolean;
}

export function extractStateCode(gstinOrPlace?: string | null): string {
  const clean = (gstinOrPlace || "").trim();
  const match = clean.match(/^(\d{2})/);
  return match ? match[1] : "";
}

export function isInterStateSupply(
  sellerStateCodeOrGstin?: string | null,
  buyerGstinOrPlace?: string | null
): boolean {
  const sellerCode = extractStateCode(sellerStateCodeOrGstin) || "27";
  const buyerCode = extractStateCode(buyerGstinOrPlace);
  if (!buyerCode) return false;
  return sellerCode !== buyerCode;
}

export function calculateInvoiceBreakdown(input: InvoiceCalculationInput) {
  const docTaxType = input.defaultTaxType || "exclusive";

  const recalculatedItems = input.items.map((item) => {
    const primaryQty = Number(item.quantity) || 0;
    const unitRate = Number(item.rate) || 0;
    const itemTaxType = item.taxType || docTaxType;
    const taxRate = Number(item.taxRate) || 0;

    let taxable = 0;
    let taxAmount = 0;
    let rawSub = 0;
    let itemDiscount = 0;

    if (itemTaxType === "inclusive") {
      // Rates include GST (With Tax)
      // rawSub is the gross amount (Qty * Rate)
      rawSub = primaryQty * unitRate;
      itemDiscount = item.discountPercent > 0
        ? (rawSub * (Number(item.discountPercent) || 0)) / 100
        : Number(item.discountAmount) || 0;
      const grossAfterDiscount = Math.max(0, rawSub - itemDiscount);

      // Back-calculate taxable value and GST
      taxable = taxRate > 0 ? grossAfterDiscount / (1 + taxRate / 100) : grossAfterDiscount;
      taxAmount = grossAfterDiscount - taxable;
    } else {
      // Rates exclude GST (Without Tax, standard)
      rawSub = primaryQty * unitRate;
      itemDiscount = item.discountPercent > 0
        ? (rawSub * (Number(item.discountPercent) || 0)) / 100
        : Number(item.discountAmount) || 0;
      taxable = Math.max(0, rawSub - itemDiscount);
      taxAmount = (taxable * taxRate) / 100;
    }

    let cgst = 0;
    let sgst = 0;
    let igst = 0;

    if (input.isInterState) {
      igst = taxAmount;
    } else {
      cgst = taxAmount / 2;
      sgst = taxAmount / 2;
    }

    return {
      ...item,
      quantity: primaryQty,
      taxType: itemTaxType,
      discountAmount: Number(itemDiscount.toFixed(2)),
      taxableAmount: Number(taxable.toFixed(2)),
      cgstAmount: Number(cgst.toFixed(2)),
      sgstAmount: Number(sgst.toFixed(2)),
      igstAmount: Number(igst.toFixed(2)),
      lineTotal: Number((taxable + taxAmount).toFixed(2)),
    };
  });

  const rawSubtotal = recalculatedItems.reduce((acc, item) => {
    return acc + ((Number(item.quantity) || 0) * (Number(item.rate) || 0));
  }, 0);

  const itemDiscounts = recalculatedItems.reduce((acc, item) => {
    return acc + Number(item.discountAmount || 0);
  }, 0);

  const taxableBase = recalculatedItems.reduce((acc, item) => acc + Number(item.taxableAmount || 0), 0);
  const discountTiming = input.discountTiming || "before_tax";
  const rawOverallDiscountInput = Number(input.overallDiscountValue) || 0;
  const beforeTaxDiscount =
    discountTiming === "before_tax"
      ? input.overallDiscountType === "percent"
        ? (taxableBase * rawOverallDiscountInput) / 100
        : rawOverallDiscountInput
      : 0;

  const finalTaxable = Math.max(0, taxableBase - beforeTaxDiscount);
  const weightedItems = recalculatedItems.map((item) => {
    const itemTaxableValue = Number(item.taxableAmount || 0);
    const share = taxableBase > 0 ? (itemTaxableValue / taxableBase) : 0;
    const weightedTaxable = finalTaxable * share;
    const taxRate = Number(item.taxRate) || 0;
    const taxAmount = (weightedTaxable * taxRate) / 100;

    let cgst = 0;
    let sgst = 0;
    let igst = 0;

    if (input.isInterState) {
      igst = taxAmount;
    } else {
      cgst = taxAmount / 2;
      sgst = taxAmount / 2;
    }

    return {
      ...item,
      taxableAmount: Number(weightedTaxable.toFixed(2)),
      cgstAmount: Number(cgst.toFixed(2)),
      sgstAmount: Number(sgst.toFixed(2)),
      igstAmount: Number(igst.toFixed(2)),
      lineTotal: Number((weightedTaxable + taxAmount).toFixed(2)),
    };
  });

  const discountedTaxableTotal = weightedItems.reduce((acc, item) => acc + Number(item.taxableAmount || 0), 0);
  const cgstTotal = weightedItems.reduce((acc, item) => acc + Number(item.cgstAmount || 0), 0);
  const sgstTotal = weightedItems.reduce((acc, item) => acc + Number(item.sgstAmount || 0), 0);
  const igstTotal = weightedItems.reduce((acc, item) => acc + Number(item.igstAmount || 0), 0);
  const taxTotal = cgstTotal + sgstTotal + igstTotal;
  const additionalCharges = input.showAdditionalCharges ? Number(input.additionalChargesAmount) || 0 : 0;
  const preRoundAfterTaxTotal = discountedTaxableTotal + taxTotal + additionalCharges;
  const afterTaxDiscount =
    discountTiming === "after_tax"
      ? input.overallDiscountType === "percent"
        ? (preRoundAfterTaxTotal * rawOverallDiscountInput) / 100
        : rawOverallDiscountInput
      : 0;
  const overallDiscount = discountTiming === "after_tax" ? afterTaxDiscount : beforeTaxDiscount;
  const totalDiscount = itemDiscounts + overallDiscount;
  const unroundedGrand = Math.max(0, preRoundAfterTaxTotal - afterTaxDiscount);

  let roundedGrand = unroundedGrand;
  let roundOff = 0;

  if (input.autoRoundOff) {
    roundedGrand = Math.round(unroundedGrand);
    roundOff = Number((roundedGrand - unroundedGrand).toFixed(2));
  } else {
    roundedGrand = Number((unroundedGrand + (Number(input.manualRoundOff) || 0)).toFixed(2));
    roundOff = Number(input.manualRoundOff) || 0;
  }

  return {
    recalculatedItems: weightedItems,
    totals: {
      totalQty: weightedItems.reduce((acc, item) => acc + (Number(item.quantity) || 0), 0),
      rawSubtotal: Number(rawSubtotal.toFixed(2)),
      itemDiscounts: Number(itemDiscounts.toFixed(2)),
      overallDiscount: Number(overallDiscount.toFixed(2)),
      totalDiscount: Number(totalDiscount.toFixed(2)),
      taxableTotal: Number(discountedTaxableTotal.toFixed(2)),
      cgstTotal: Number(cgstTotal.toFixed(2)),
      sgstTotal: Number(sgstTotal.toFixed(2)),
      igstTotal: Number(igstTotal.toFixed(2)),
      taxTotal: Number(taxTotal.toFixed(2)),
      additionalCharges,
      roundOff,
      grandTotal: Math.max(0, roundedGrand),
    },
  };
}

export interface PaymentCalculationInput {
  grandTotal: number;
  paymentMethod: string;
  markAsFullyPaid?: boolean;
  amountReceived?: number;
}

export interface PaymentCalculationResult {
  paidAmount: number;
  balanceDue: number;
  status: "paid" | "partial" | "unpaid";
}

/**
 * Calculates payment status, paidAmount, and balanceDue based on payment method and receipt status.
 * Retail sales bills (Cash, UPI, Card, Net Banking, Cheque) default to "paid", markAsFullyPaid: true, paidAmount: grandTotal, balanceDue: 0.
 * Credit invoices default to "unpaid", markAsFullyPaid: false, paidAmount: 0, balanceDue: grandTotal.
 */
export function calculatePaymentStatusAndBalance(input: PaymentCalculationInput): PaymentCalculationResult {
  const isCredit = input.paymentMethod === "Credit";
  const rawReceived = Number(input.amountReceived) || 0;
  const grandTotal = Number(input.grandTotal) || 0;

  // Explicit partial payment: when received amount is positive but less than grand total, without explicit markAsFullyPaid override
  const isExplicitPartial = rawReceived > 0 && rawReceived < grandTotal && input.markAsFullyPaid !== true;

  // Fully paid if:
  // 1. Explicitly marked as fully paid, OR
  // 2. Amount received covers or exceeds grand total (when grandTotal > 0), OR
  // 3. Retail payment method without explicit unmark AND without an explicit partial payment
  const isFullyPaid =
    !isExplicitPartial &&
    (input.markAsFullyPaid === true ||
      (!isCredit && input.markAsFullyPaid !== false) ||
      (grandTotal > 0 && rawReceived >= grandTotal));

  if (isFullyPaid) {
    return {
      paidAmount: grandTotal,
      balanceDue: 0,
      status: "paid",
    };
  }

  const paidAmount = Math.min(grandTotal, Math.max(0, rawReceived));
  const balanceDue = Math.max(0, grandTotal - paidAmount);
  const status = balanceDue <= 0.005 ? "paid" : paidAmount > 0 ? "partial" : "unpaid";

  return {
    paidAmount: Number(paidAmount.toFixed(2)),
    balanceDue: Number(balanceDue.toFixed(2)),
    status,
  };
}

