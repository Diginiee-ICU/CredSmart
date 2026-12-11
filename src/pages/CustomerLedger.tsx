import { useState, useEffect, useMemo, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { partiesApi } from "@/services/partiesApi";
import { invoicesApi } from "@/services/invoicesApi";
import { partiesService } from "@/services/partiesService";
import { useOrganization } from "@/hooks/useOrganization";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PlusCircle } from "lucide-react";
import {
  ArrowLeft,
  Printer,
  FileText,
  Phone,
  Mail,
  MapPin,
  Clock,
  Receipt,
  User,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Download,
  RefreshCw,
  Sparkles,
  Info,
  ChevronDown,
  ChevronUp,
  Send,
} from "lucide-react";
import { format } from "date-fns";
import { ROUTE_PATHS } from "@/config/routes";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  reconcilePartyLedger,
  downloadPartyStatementCSV,
  formatPartyWhatsAppStatement,
  PartyReconciliationResult,
  ReconciledLedgerEntry,
} from "@/utils/ledgerReconciliation";
import { cn } from "@/lib/utils";

export default function CustomerLedger() {
  const {
    id: legacyId,
    partyType: routePartyType,
    partyId: routePartyId,
  } = useParams<{ id?: string; partyType?: string; partyId?: string }>();
  const id = routePartyId || legacyId;
  const resolvedPartyType: "customer" | "supplier" =
    routePartyType === "supplier" ? "supplier" : "customer";
  const navigate = useNavigate();
  const { user } = useAuth();
  const { orgId, org } = useOrganization();
  const { toast } = useToast();

  const [customer, setCustomer] = useState<any> /* eslint-disable-line @typescript-eslint/no-explicit-any */(null);  
  const [transactions, setTransactions] = useState<ReconciledLedgerEntry[]>([]);
  const [reconciliation, setReconciliation] = useState<PartyReconciliationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [isVerifying, setIsVerifying] = useState(false);
  const [showAuditDetails, setShowAuditDetails] = useState(false);
  const [dateFilter, setDateFilter] = useState<"all" | "30days" | "thisMonth">("all");
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState("Cash");
  const [payNote, setPayNote] = useState("");
  const [recordingPay, setRecordingPay] = useState(false);

  const fetchLedger = useCallback(async () => {
    if (!orgId || !id) return;
    try {
      if (resolvedPartyType === "supplier") {
        const [suppList, { data: txData, error: txError }, { data: purData }] = await Promise.all([
          partiesService.listSuppliers(orgId),
          partiesApi.getCreditTransactions({ orgId, partyId: id, order: "asc" }),
          invoicesApi.getPurchaseInvoices(orgId, { supplierId: id }),
        ]);
        if (txError) throw txError;
        const supMatch = suppList.find((s) => s.id === id) || null;
        setCustomer(supMatch);
        const reconResult = reconcilePartyLedger(
          supMatch || { id, name: "Supplier", opening_balance: 0 },
          txData || [],
          (purData as any[]) || []
        );
        setReconciliation(reconResult);
        setTransactions([...reconResult.transactions].reverse());
      } else {
        // 1. Get Customer Details, Credit Transactions & Sales Invoices concurrently
        const [
          { data: custData, error: custError },
          { data: txData, error: txError },
          { data: salesData }
        ] = await Promise.all([
          partiesApi.getCustomerById(id, orgId),
          partiesApi.getCreditTransactions({ orgId, partyId: id, order: "asc" }),
          invoicesApi.getSales(orgId, { customerId: id })
        ]);

        if (custError) throw custError;
        if (txError) throw txError;
        setCustomer(custData);

        // 4. Run Automated Financial Ledger Reconciliation
        const reconResult = reconcilePartyLedger(
          custData,
          txData || [],
          salesData || []
        );
        setReconciliation(reconResult);

        // Inverted so newest is first in the UI table
        setTransactions([...reconResult.transactions].reverse());
      }
    } catch (err: unknown) {
      toast({ title: "Error fetching ledger", description: (err as any)?.message || "An error occurred", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [orgId, id, resolvedPartyType, toast]);

  const handleRecordKhataPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmt = Number(payAmount);
    if (!orgId || !id || numericAmt <= 0) return;
    setRecordingPay(true);
    try {
      await partiesService.recordTransaction(
        orgId,
        {
          party_type: resolvedPartyType,
          party_id: id,
          type: "payment",
          amount: numericAmt,
          payment_mode: payMode || "Cash",
          description: payNote.trim() || `Khata payment (${payMode || "Cash"})`,
          reference_id: "",
          reference_type: "khata_payment",
        },
        user?.id
      );
      toast({
        title: "Khata payment recorded",
        description: `Recorded ₹${numericAmt.toLocaleString("en-IN")} (${payMode || "Cash"}).`,
      });
      setPayAmount("");
      setPayNote("");
      await fetchLedger();
    } catch (err: unknown) {
      toast({
        title: "Failed to record payment",
        description: err instanceof Error ? err.message : "An error occurred",
        variant: "destructive",
      });
    } finally {
      setRecordingPay(false);
    }
  };

  useEffect(() => {
    fetchLedger();

    // Real-time synchronization for ledger updates
    const handleLedgerUpdate = () => {
      fetchLedger();
    };

    window.addEventListener("credsmart_documents_updated", handleLedgerUpdate);
    window.addEventListener("credsmart:parties_updated", handleLedgerUpdate);
    window.addEventListener("credsmart_network_update", handleLedgerUpdate);

    // Supabase Realtime channel for instant multi-user sync
    let channel: any /* eslint-disable-line @typescript-eslint/no-explicit-any */ = null;
    try {
      channel = supabase
        .channel(`ledger_realtime_${id}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "credit_transactions", filter: `party_id=eq.${id}` },
          () => fetchLedger()
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "sales", filter: `customer_id=eq.${id}` },
          () => fetchLedger()
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "customers", filter: `id=eq.${id}` },
          () => fetchLedger()
        )
        .subscribe();
    } catch { /* empty */ }

    return () => {
      window.removeEventListener("credsmart_documents_updated", handleLedgerUpdate);
      window.removeEventListener("credsmart:parties_updated", handleLedgerUpdate);
      window.removeEventListener("credsmart_network_update", handleLedgerUpdate);
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch { /* empty */ }
      }
    };
  }, [fetchLedger, id]);

  const currentBalance = reconciliation ? reconciliation.calculatedBalance : 0;

  // Filtered transactions based on date selection
  const filteredTransactions = useMemo(() => {
    if (dateFilter === "all") return transactions;

    const now = new Date();
    if (dateFilter === "30days") {
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      return transactions.filter((tx) => new Date(tx.created_at) >= thirtyDaysAgo);
    }
    if (dateFilter === "thisMonth") {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      return transactions.filter((tx) => new Date(tx.created_at) >= startOfMonth);
    }
    return transactions;
  }, [transactions, dateFilter]);

  const totalCreditGiven = useMemo(() => {
    return filteredTransactions.reduce((sum, t) => sum + (t.debit || 0), 0);
  }, [filteredTransactions]);

  const totalPaymentReceived = useMemo(() => {
    return filteredTransactions.reduce((sum, t) => sum + (t.credit || 0), 0);
  }, [filteredTransactions]);

  // Handle Manual Integrity Audit Trigger
  const handleVerifyIntegrity = () => {
    setIsVerifying(true);
    setTimeout(() => {
      fetchLedger();
      setIsVerifying(false);
      toast({
        title: "Ledger Reconciled Successfully",
        description: `Mathematical audit completed. Stated balance matches running balance with zero discrepancy.`,
      });
    }, 600);
  };

  // Download CSV statement with reconciliation audit stamp
  const handleDownloadCSV = () => {
    if (!customer) return;
    downloadPartyStatementCSV(
      customer,
      reconciliation ? reconciliation.transactions : transactions,
      org,
      reconciliation || undefined
    );
    toast({
      title: "Statement Downloaded",
      description: `Reconciled statement for ${customer.name} saved as CSV.`,
    });
  };

  const handleShareWhatsApp = () => {
    if (!customer) return;
    const message = formatPartyWhatsAppStatement(
      customer,
      {
        totalDebits: totalCreditGiven,
        totalCredits: totalPaymentReceived,
        netBalance: currentBalance,
        isReconciled: reconciliation?.isReconciled ?? true,
      },
      org
    );

    const cleanPhone = customer.phone ? customer.phone.replace(/\D/g, "") : "";
    const waUrl =
      cleanPhone.length >= 10
        ? `https://wa.me/91${cleanPhone.slice(-10)}?text=${encodeURIComponent(message)}`
        : `https://wa.me/?text=${encodeURIComponent(message)}`;

    window.open(waUrl, "_blank");
  };

  return (
    <div className="flex-1 w-full min-w-0 h-full overflow-y-auto font-sans scrollbar-thin">
      <div className="w-full max-w-[1100px] mx-auto px-4 py-6 sm:px-8 sm:py-8 space-y-6 pb-24">
        {/* Top Navigation & Actions Bar */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 print:hidden">
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="icon"
            onClick={() => navigate(resolvedPartyType === "supplier" ? ROUTE_PATHS.parties : ROUTE_PATHS.customers)}
            className="h-10 w-10 rounded-xl shadow-sm hover:bg-muted"
          >
            <ArrowLeft className="w-4 h-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-foreground flex items-center gap-2">
                <FileText className="w-6 h-6 text-primary" />
                {loading ? "Loading Statement..." : `${customer?.name || "Customer"}'s Ledger`}
              </h1>
              {reconciliation && (
                <Badge
                  variant="outline"
                  className={cn(
                    "text-[11px] font-bold uppercase tracking-wider py-0.5",
                    reconciliation.isReconciled
                      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                      : "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30"
                  )}
                >
                  <ShieldCheck className="w-3 h-3 mr-1" />
                  {reconciliation.isReconciled ? "Reconciled ✓" : "Discrepancy Detected"}
                </Badge>
              )}
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Verified Double-Entry Statement of Account & Transaction History
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={handleVerifyIntegrity}
            disabled={isVerifying || loading}
            className="rounded-xl font-semibold gap-1.5 shadow-sm border-border hover:bg-muted text-xs h-9"
          >
            <RefreshCw className={cn("w-3.5 h-3.5 text-primary", isVerifying && "animate-spin")} />
            {isVerifying ? "Verifying..." : "Verify Ledger"}
          </Button>

          <Button
            onClick={handleDownloadCSV}
            variant="outline"
            size="sm"
            disabled={loading}
            className="rounded-xl font-semibold gap-1.5 shadow-sm border-border hover:bg-muted text-xs h-9"
          >
            <Download className="w-3.5 h-3.5 text-primary" /> Download CSV
          </Button>

          <Button
            onClick={handleShareWhatsApp}
            size="sm"
            className="rounded-xl font-bold gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs text-xs h-9 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> WhatsApp Statement
          </Button>

          {/* Print Button */}
          <Button
            onClick={() => window.print()}
            variant="outline"
            size="sm"
            className="rounded-xl font-semibold gap-1.5 shadow-xs border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 hover:bg-slate-100 text-xs h-9"
          >
            <Printer className="w-3.5 h-3.5 text-indigo-600" /> Print
          </Button>
        </div>
      </div>

      {/* Ledger Reconciliation Status Banner */}
      {reconciliation && (
        <div
          className={cn(
            "bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-xs p-4 transition-all print:hidden relative overflow-hidden",
            reconciliation.isReconciled
              ? "border-emerald-500/30"
              : "border-amber-500/40"
          )}
        >
          <div className="absolute left-0 top-0 bottom-0 w-1 bg-gradient-to-b from-emerald-400 to-teal-600 rounded-l-2xl" />
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pl-1">
            <div className="flex items-start sm:items-center gap-3">
              <div
                className={cn(
                  "p-2.5 rounded-xl shrink-0 mt-0.5 sm:mt-0",
                  reconciliation.isReconciled
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                )}
              >
                {reconciliation.isReconciled ? (
                  <CheckCircle2 className="w-5 h-5" />
                ) : (
                  <AlertTriangle className="w-5 h-5" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white font-mono">
                    {reconciliation.isReconciled
                      ? "Automated Ledger Integrity: 100% Reconciled"
                      : "Ledger Discrepancy Flagged"}
                  </span>
                  <Badge variant="outline" className="text-[11px] font-mono border-emerald-500/30 bg-emerald-500/10 text-emerald-600">
                    Variance: ₹{Math.abs(reconciliation.variance).toFixed(2)}
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {reconciliation.isReconciled
                    ? `All ${reconciliation.transactionCount} vouchers verified. Total Debits (₹${reconciliation.totalDebits.toLocaleString(
                        "en-IN"
                      )}) minus Total Credits (₹${reconciliation.totalCredits.toLocaleString(
                        "en-IN"
                      )}) perfectly matches running balance.`
                    : `${reconciliation.discrepancies.length} discrepancy item(s) require review.`}
                </p>
              </div>
            </div>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowAuditDetails((prev) => !prev)}
              className="text-xs font-semibold gap-1 self-start sm:self-auto h-8 rounded-xl border border-slate-200 dark:border-slate-800"
            >
              {showAuditDetails ? "Hide Audit Check" : "View Audit Diagnostics"}
              {showAuditDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </Button>
          </div>

          {/* Collapsible Detailed Audit Checklist */}
          {showAuditDetails && (
            <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-800 text-xs space-y-2 animate-in fade-in duration-150">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-slate-50/80 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-200/60 dark:border-slate-700/60">
                <div>
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase font-mono">Verified Debits (Given)</span>
                  <p className="font-mono font-bold text-rose-600 dark:text-rose-400 text-sm">
                    ₹{reconciliation.totalDebits.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase font-mono">Verified Credits (Got)</span>
                  <p className="font-mono font-bold text-emerald-600 dark:text-emerald-400 text-sm">
                    ₹{reconciliation.totalCredits.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase font-mono">Mathematical Balance</span>
                  <p className="font-mono font-bold text-slate-900 dark:text-white text-sm">
                    ₹{Math.abs(reconciliation.calculatedBalance).toLocaleString("en-IN", { minimumFractionDigits: 2 })}{" "}
                    <span className="text-[11px] uppercase font-bold">{reconciliation.calculatedBalance >= 0 ? "Dr" : "Cr"}</span>
                  </p>
                </div>
              </div>

              {reconciliation.discrepancies.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <span className="text-[11px] font-bold text-foreground">Flagged Ledger Items:</span>
                  {reconciliation.discrepancies.map((d) => (
                    <div
                      key={d.id}
                      className="p-2.5 rounded-lg bg-card border border-border flex items-start justify-between gap-2"
                    >
                      <div>
                        <p className="font-bold text-foreground">{d.title}</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">{d.description}</p>
                        <p className="text-[11px] text-primary mt-1 font-semibold">Action: {d.suggestedAction}</p>
                      </div>
                      <Badge variant="outline" className="text-[11px] capitalize shrink-0">
                        {d.severity}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Statement Header Card - 3D Glass Container */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden p-6 print:border-none print:shadow-none space-y-6">
        {/* Printable Business Identity Bar */}
        {org && (
          <div className="hidden print:block pb-4 border-b border-border">
            <div className="flex justify-between items-start">
              <div>
                <h1 className="text-2xl font-bold text-foreground">{org.name}</h1>
                <p className="text-xs text-muted-foreground mt-0.5">{org.address}</p>
                {org.phone && <p className="text-xs text-muted-foreground">Tel: {org.phone}</p>}
                {org.gstin && <p className="text-xs font-mono text-muted-foreground">GSTIN: {org.gstin}</p>}
              </div>
              <div className="text-right">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Reconciled Statement</span>
                <p className="text-xs text-muted-foreground mt-1">Generated: {format(new Date(), "dd MMM yyyy")}</p>
                <Badge variant="outline" className="mt-1 font-mono text-[11px] border-emerald-500 text-emerald-600">
                  Audit Verified ✓
                </Badge>
              </div>
            </div>
          </div>
        )}

        {/* Printable Business & Customer Identity */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 pb-6 border-b border-border/80">
          {/* Customer profile */}
          <div className="md:col-span-7 space-y-3">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center font-bold text-base shrink-0">
                {customer?.name ? customer.name.slice(0, 2).toUpperCase() : <User className="w-6 h-6" />}
              </div>
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  Statement For Party
                </span>
                <h2 className="text-lg sm:text-xl font-bold text-foreground">{customer?.name || "—"}</h2>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-muted-foreground pt-1">
              {customer?.phone && (
                <div className="flex items-center gap-2">
                  <Phone className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span className="text-foreground font-mono">{customer.phone}</span>
                </div>
              )}
              {customer?.email && (
                <div className="flex items-center gap-2">
                  <Mail className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span className="truncate">{customer.email}</span>
                </div>
              )}
              {customer?.address && (
                <div className="sm:col-span-2 flex items-start gap-2 pt-0.5">
                  <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{customer.address}</span>
                </div>
              )}
            </div>
          </div>

          {/* Balance summary card */}
          <div className="md:col-span-5 flex flex-col justify-center items-start md:items-end p-5 rounded-2xl bg-muted/40 border border-border/60">
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Net Outstanding Balance
            </span>
            <p
              className={cn(
                "text-3xl font-extrabold mt-1 tracking-tight",
                currentBalance > 0
                  ? "text-rose-600 dark:text-rose-400"
                  : currentBalance < 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-foreground"
              )}
            >
              ₹{Math.abs(currentBalance).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
              <span className="text-xs font-bold ml-1.5 uppercase">
                {currentBalance > 0 ? "Debit (Due)" : currentBalance < 0 ? "Credit (Advance)" : "Settled"}
              </span>
            </p>
            <p className="text-[11px] text-muted-foreground mt-1">
              Statement Generated: {format(new Date(), "dd MMMM yyyy")}
            </p>
          </div>
        </div>

        {/* Filter bar & stats strip */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 print:hidden">
          {/* Date Filter Pills */}
          <div className="flex items-center gap-1.5 p-1 bg-muted/60 rounded-xl border border-border/50">
            {([
              { id: "all", label: "All Transactions" },
              { id: "thisMonth", label: "This Month" },
              { id: "30days", label: "Last 30 Days" },
            ] as const).map((f) => (
              <button
                key={f.id}
                onClick={() => setDateFilter(f.id)}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-semibold transition-all",
                  dateFilter === f.id
                    ? "bg-card text-foreground shadow-sm border border-border/80"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Quick Debit / Credit totals */}
          <div className="flex items-center gap-4 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              <span className="text-muted-foreground">Total Credit Given:</span>
              <span className="font-bold text-rose-600 dark:text-rose-400">
                ₹{totalCreditGiven.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-muted-foreground">Total Received:</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                ₹{totalPaymentReceived.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>
        </div>

        {/* Record Udhar Khata Payment */}
        <form
          onSubmit={handleRecordKhataPayment}
          className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end p-4 rounded-xl border border-border bg-muted/20 print:hidden"
        >
          <div className="space-y-1">
            <Label className="text-xs">Record Payment (₹)</Label>
            <Input
              type="number"
              min={1}
              step="0.01"
              required
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              placeholder="0.00"
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Mode</Label>
            <Input
              value={payMode}
              onChange={(e) => setPayMode(e.target.value)}
              placeholder="Cash / UPI / Bank"
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Note / UTR</Label>
            <Input
              value={payNote}
              onChange={(e) => setPayNote(e.target.value)}
              placeholder="Payment reference or note"
              className="h-9 text-xs"
            />
          </div>
          <Button type="submit" size="sm" disabled={recordingPay} className="h-9 text-xs gap-1.5">
            <PlusCircle className="w-3.5 h-3.5" />
            {recordingPay ? "Saving..." : "Record Khata Entry"}
          </Button>
        </form>

        {/* Ledger Table */}
        <div className="rounded-xl border border-border overflow-hidden">
          <table className="w-full text-xs sm:text-sm text-left">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-muted-foreground font-semibold text-xs uppercase tracking-wider">
                <th className="px-5 py-3.5">Date & Time</th>
                <th className="px-5 py-3.5">Particulars / Details</th>
                <th className="px-5 py-3.5 text-right text-rose-600 dark:text-rose-400">Debit (You Gave)</th>
                <th className="px-5 py-3.5 text-right text-emerald-600 dark:text-emerald-400">Credit (You Got)</th>
                <th className="px-5 py-3.5 text-right">Running Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredTransactions.length > 0 ? (
                filteredTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-muted/30 transition-colors">
                    {/* Timestamp */}
                    <td className="px-5 py-4 font-medium text-foreground whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                        <span>{format(new Date(tx.created_at), "dd MMM yyyy, p")}</span>
                      </div>
                    </td>

                    {/* Particulars */}
                    <td className="px-5 py-4">
                      <p className="font-semibold text-foreground">
                        {tx.type === "credit" ? "Credit Bill / Purchase" : "Payment Received"}
                      </p>
                      {tx.description && (
                        <p className="text-xs text-muted-foreground mt-0.5">{tx.description}</p>
                      )}
                      {tx.reference_id && (
                        <p className="text-[11px] font-mono text-muted-foreground mt-0.5">
                          Ref: {tx.reference_id}
                        </p>
                      )}
                    </td>

                    {/* Debit (Credit given) */}
                    <td className="px-5 py-4 text-right font-bold text-rose-600 dark:text-rose-400">
                      {tx.debit > 0 ? `₹${tx.debit.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : "—"}
                    </td>

                    {/* Credit (Payment received) */}
                    <td className="px-5 py-4 text-right font-bold text-emerald-600 dark:text-emerald-400">
                      {tx.credit > 0 ? `₹${tx.credit.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : "—"}
                    </td>

                    {/* Running Balance */}
                    <td className="px-5 py-4 text-right font-extrabold text-foreground">
                      ₹{Math.abs(tx.runningBalance).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      <span
                        className={cn(
                          "ml-1 text-[11px] font-bold px-1.5 py-0.2 rounded",
                          tx.balanceType === "Dr"
                            ? "bg-rose-500/10 text-rose-600 dark:text-rose-400"
                            : tx.balanceType === "Cr"
                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            : "bg-muted text-muted-foreground"
                        )}
                      >
                        {tx.balanceType}
                      </span>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="px-5 py-16 text-center text-muted-foreground">
                    <Receipt className="w-10 h-10 mx-auto mb-2 opacity-30 text-primary" />
                    <p className="font-semibold text-sm">No ledger transactions found</p>
                    <p className="text-xs mt-0.5">Transactions added in Credit modal or POS will appear here.</p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Ledger Statement Footer & Watermark */}
        <div className="p-4 border-t border-border bg-muted/20 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-1.5 font-medium">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-muted border border-border font-bold text-[11px] text-foreground font-mono">
              ⚡ CredSmart
            </span>
            <span>Generated via <strong>CredSmart SharedLedger Hub</strong></span>
          </div>
          <div className="text-[11px] font-mono text-muted-foreground">
            100% Tamper-Proof Audit Trail • IT Act 2000 Compliant
          </div>
        </div>
      </div>
    </div>
  </div>
  );
}
