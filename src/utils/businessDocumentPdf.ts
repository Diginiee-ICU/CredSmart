import jsPDF from "jspdf";
import html2canvas from "html2canvas";

export async function captureElementToA4PdfBlob(element: HTMLElement): Promise<Blob> {
  const captureId = `pdf-capture-${Date.now()}`;
  element.setAttribute("data-pdf-capture", captureId);
  try {
    if (typeof document !== "undefined" && "fonts" in document) {
      await document.fonts.ready;
    }

    const canvas = await html2canvas(element, {
      scale: 2,
      useCORS: true,
      backgroundColor: "#ffffff",
      windowWidth: 1024,
      scrollX: 0,
      scrollY: 0,
      onclone: (clonedDoc) => {
        const target = clonedDoc.querySelector<HTMLElement>(
          `[data-pdf-capture="${captureId}"]`
        );
        if (!target) return;

        target.style.width = "794px";
        target.style.minWidth = "794px";
        target.style.maxWidth = "794px";
        target.style.padding = "24px";
        target.style.backgroundColor = "#ffffff";
        target.style.overflow = "visible";
        target.style.maxHeight = "none";
        target.style.boxSizing = "border-box";

        target
          .querySelectorAll<HTMLElement>(".overflow-x-auto, .overflow-y-auto, table")
          .forEach((node) => {
            node.style.overflow = "visible";
            node.style.maxHeight = "none";
            if (node.tagName === "TABLE") {
              node.style.width = "100%";
              node.style.minWidth = "0";
            }
          });
      },
    });

    const imgData = canvas.toDataURL("image/png");
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgWidth = pageWidth;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;

    let heightLeft = imgHeight;
    let position = 0;
    pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
    heightLeft -= pageHeight;

    while (heightLeft > 1) {
      position = heightLeft - imgHeight;
      pdf.addPage();
      pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
    }

    return pdf.output("blob");
  } finally {
    element.removeAttribute("data-pdf-capture");
  }
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadBusinessDocumentPdf(
  doc: {
    documentNumber: string;
    partyName?: string;
    docDate?: string;
    grandTotal: number;
  },
  element?: HTMLElement | null,
  storeName = "CredSmart"
) {
  if (element) {
    const blob = await captureElementToA4PdfBlob(element);
    triggerBlobDownload(blob, `${doc.documentNumber.replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`);
    return;
  }

  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  pdf.setFontSize(14);
  pdf.text(storeName, 14, 18);
  pdf.setFontSize(11);
  pdf.text(`Document: ${doc.documentNumber}`, 14, 28);
  if (doc.partyName) pdf.text(`Party: ${doc.partyName}`, 14, 35);
  if (doc.docDate) pdf.text(`Date: ${doc.docDate}`, 14, 42);
  pdf.text(`Grand Total: INR ${doc.grandTotal.toFixed(2)}`, 14, 49);
  const blob = pdf.output("blob");
  triggerBlobDownload(blob, `${doc.documentNumber.replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`);
}

export function shareInvoiceOnWhatsApp(
  doc: {
    documentNumber: string;
    partyName: string;
    partyPhone?: string;
    docDate: string;
    taxableTotal: number;
    taxTotal: number;
    grandTotal: number;
    status: string;
  },
  storeName = "CredSmart"
) {
  const phoneDigits = (doc.partyPhone || "").replace(/[^0-9]/g, "");
  const formattedPhone = phoneDigits.length === 10 ? `91${phoneDigits}` : phoneDigits;
  const text = encodeURIComponent(
    `*${storeName}*\n` +
      `Tax Invoice: *${doc.documentNumber}*\n` +
      `Date: ${doc.docDate}\n` +
      `Party: ${doc.partyName}\n` +
      `Taxable: ₹${doc.taxableTotal.toFixed(2)} | GST: ₹${doc.taxTotal.toFixed(2)}\n` +
      `*Grand Total: ₹${doc.grandTotal.toFixed(2)}*\n` +
      `Status: ${doc.status.toUpperCase()}`
  );
  const base = formattedPhone
    ? `https://wa.me/${formattedPhone}?text=${text}`
    : `https://wa.me/?text=${text}`;
  window.open(base, "_blank", "noopener,noreferrer");
}
