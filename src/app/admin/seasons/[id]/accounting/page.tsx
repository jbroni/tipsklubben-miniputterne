"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  FINE_KEYS,
  FINE_LABELS,
  type EligibleCoupon,
  type FineKey,
  type Fines,
  type SeasonAccounting,
} from "@/lib/season-accounting";

interface AccountingResponse {
  season: { id: string; name: string };
  accounting: SeasonAccounting;
}

interface Message {
  type: "success" | "error";
  text: string;
}

interface FormState {
  // Payout inputs keyed by couponKey(); raw text as typed by the admin
  payouts: Record<string, string>;
  fines: Record<FineKey, string>;
}

const fmtKr = (amount: number) =>
  amount.toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " kr";

const toInputValue = (amount: number | null) =>
  amount === null ? "" : amount.toFixed(2).replace(".", ",");

// Danish input: "." is a thousands separator, "," is the decimal separator.
// Empty -> null. Invalid, negative or >2 decimals -> NaN. Otherwise a kr amount.
const parseAmount = (raw: string): number | null => {
  const normalized = raw.replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
  if (normalized === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return NaN;
  return Number(normalized);
};

const couponKey = (c: EligibleCoupon) =>
  c.kind === "joint" ? `joint:${c.roundId}` : `individual:${c.roundId}:${c.userId ?? ""}`;

const couponLabel = (c: EligibleCoupon) => {
  const base = c.kind === "joint" ? "Fælleskupon" : (c.name ?? "Ukendt");
  const correct = c.correct === null ? "ikke afgjort" : `${c.correct} rigtige`;
  return `${base} – ${correct}`;
};

function buildForm(accounting: SeasonAccounting): FormState {
  const payouts: Record<string, string> = {};
  for (const c of accounting.eligible) {
    payouts[couponKey(c)] = toInputValue(c.payout);
  }
  const fines = {} as Record<FineKey, string>;
  for (const key of FINE_KEYS) {
    fines[key] = toInputValue(accounting.fines[key]);
  }
  return { payouts, fines };
}

function groupEligibleByRound(eligible: EligibleCoupon[]) {
  const groups: { roundNumber: number; coupons: EligibleCoupon[] }[] = [];
  for (const c of eligible) {
    const last = groups[groups.length - 1];
    if (last && last.roundNumber === c.roundNumber) {
      last.coupons.push(c);
    } else {
      groups.push({ roundNumber: c.roundNumber, coupons: [c] });
    }
  }
  return groups;
}

function KrInput({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <div className="relative w-full sm:w-40 shrink-0">
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        className="input pr-12 text-right font-mono"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-sm text-muted">
        kr
      </span>
    </div>
  );
}

export default function SeasonAccountingPage() {
  const params = useParams();
  const seasonId = params.id as string;
  const url = `/api/admin/seasons/${seasonId}/accounting`;

  const [data, setData] = useState<AccountingResponse | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  const applyResponse = (body: AccountingResponse) => {
    setData(body);
    setForm(buildForm(body.accounting));
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(url);
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !json.data) {
          setLoadError(json.error ?? "Kunne ikke hente regnskabet");
          return;
        }
        applyResponse(json.data);
      } catch {
        if (!cancelled) setLoadError("Kunne ikke hente regnskabet");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seasonId]);

  const save = async () => {
    if (!data || !form) return;
    setMessage(null);

    const jointPayouts: { roundId: string; amount: number | null }[] = [];
    const individualPayouts: { roundId: string; userId: string; amount: number | null }[] = [];
    let invalid = false;

    for (const c of data.accounting.eligible) {
      const amount = parseAmount(form.payouts[couponKey(c)] ?? "");
      if (typeof amount === "number" && Number.isNaN(amount)) {
        invalid = true;
        break;
      }
      if (c.kind === "joint") {
        jointPayouts.push({ roundId: c.roundId, amount });
      } else {
        individualPayouts.push({ roundId: c.roundId, userId: c.userId ?? "", amount });
      }
    }

    const fines = {} as Fines;
    for (const key of FINE_KEYS) {
      const amount = parseAmount(form.fines[key]);
      if (typeof amount === "number" && Number.isNaN(amount)) {
        invalid = true;
        break;
      }
      fines[key] = amount ?? 0;
    }

    if (invalid) {
      setMessage({
        type: "error",
        text: "Tjek beløbene – brug kun positive tal, f.eks. 12,50.",
      });
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fines, jointPayouts, individualPayouts }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.data) {
        setMessage({ type: "error", text: json.error ?? "Regnskabet kunne ikke gemmes" });
        return;
      }
      applyResponse(json.data);
      setMessage({ type: "success", text: "Regnskabet er gemt" });
    } catch {
      setMessage({ type: "error", text: "Netværksfejl – regnskabet blev ikke gemt" });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="text-center py-20 text-muted">Indlæser...</div>;
  }

  if (!data || !form) {
    return (
      <div className="space-y-6">
        <Link href="/admin" className="text-sm text-brand hover:underline">
          ← Admin
        </Link>
        <div className="bg-signal-soft border border-[#eed7d0] text-signal rounded-lg px-4 py-3 text-sm">
          {loadError ?? "Kunne ikke hente regnskabet"}
        </div>
      </div>
    );
  }

  const { season, accounting } = data;
  const payoutGroups = groupEligibleByRound(accounting.eligible);
  const expenseLines = accounting.expenseLines.filter((l) => l.kind !== "fine");
  const netClass = accounting.net >= 0 ? "text-brand" : "text-signal";

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Link href="/admin" className="text-sm text-brand hover:underline">
          ← Admin
        </Link>
        <h1 className="font-display text-2xl font-semibold text-ink">
          Regnskab – {season.name}
        </h1>
      </div>

      {/* Gevinster */}
      <section className="card space-y-5">
        <h2 className="font-display text-lg font-semibold text-ink">Gevinster</h2>
        {payoutGroups.length === 0 ? (
          <p className="text-sm text-muted">Ingen kuponer med 10+ rigtige endnu.</p>
        ) : (
          payoutGroups.map((group) => (
            <div key={group.roundNumber} className="space-y-3">
              <h3 className="kicker">Runde {group.roundNumber}</h3>
              {group.coupons.map((c) => {
                const key = couponKey(c);
                return (
                  <div
                    key={key}
                    className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4"
                  >
                    <span className="flex-1 text-sm text-ink">{couponLabel(c)}</span>
                    <KrInput
                      label={`Gevinst for ${couponLabel(c)}`}
                      placeholder="0,00"
                      value={form.payouts[key] ?? ""}
                      onChange={(value) =>
                        setForm({ ...form, payouts: { ...form.payouts, [key]: value } })
                      }
                    />
                  </div>
                );
              })}
            </div>
          ))
        )}
      </section>

      {/* Udgifter */}
      <section className="card space-y-5">
        <h2 className="font-display text-lg font-semibold text-ink">Udgifter</h2>
        <p className="text-xs text-muted">
          Enkeltkuponer koster 6 kr pr. runde; systemer koster 1 kr pr. række.
        </p>

        <div className="divide-y divide-line-card border-y border-line-card">
          {expenseLines.length === 0 ? (
            <p className="py-3 text-sm text-muted">Ingen udgifter endnu.</p>
          ) : (
            expenseLines.map((line, i) => (
              <div key={`${line.label}-${i}`} className="flex items-center justify-between gap-4 py-2.5 text-sm">
                <span className="text-ink">{line.label}</span>
                <span className="font-mono text-ink-tertiary whitespace-nowrap">
                  {fmtKr(line.amount)}
                </span>
              </div>
            ))
          )}
        </div>

        <div className="space-y-3">
          <h3 className="kicker">Bøder</h3>
          {FINE_KEYS.map((key) => (
            <div
              key={key}
              className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4"
            >
              <span className="flex-1 text-sm text-ink">{FINE_LABELS[key]}</span>
              <KrInput
                label={FINE_LABELS[key]}
                placeholder="0,00"
                value={form.fines[key]}
                onChange={(value) =>
                  setForm({ ...form, fines: { ...form.fines, [key]: value } })
                }
              />
            </div>
          ))}
        </div>
      </section>

      {/* Resultat */}
      <section className="card space-y-4">
        <h2 className="font-display text-lg font-semibold text-ink">Resultat</h2>
        <dl className="space-y-2 text-sm">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-ink-tertiary">Indtægter</dt>
            <dd className="font-mono text-ink">{fmtKr(accounting.totalIncome)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-ink-tertiary">Udgifter</dt>
            <dd className="font-mono text-ink">{fmtKr(accounting.totalExpenses)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-line-card pt-2">
            <dt className="font-semibold text-ink">Netto</dt>
            <dd className={`font-mono font-semibold ${netClass}`}>{fmtKr(accounting.net)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-ink-tertiary">Deltagere</dt>
            <dd className="font-mono text-ink">{accounting.participants.length}</dd>
          </div>
        </dl>
      </section>

      {/* Pr. person */}
      <section className="card space-y-4">
        <h2 className="font-display text-lg font-semibold text-ink">Pr. person</h2>
        {accounting.perPerson === null ? (
          <p className="text-sm text-muted">Ingen deltagere</p>
        ) : (
          <>
            <p className="text-sm text-ink-tertiary">
              Pr. person: <span className="font-mono text-ink">{fmtKr(accounting.perPerson)}</span>
            </p>
            <ul className="divide-y divide-line-card border-y border-line-card">
              {accounting.participants.map((p) => {
                const amount = accounting.perPerson ?? 0;
                const text =
                  amount > 0
                    ? `Modtager ${fmtKr(amount)}`
                    : amount < 0
                    ? `Skal betale ${fmtKr(-amount)}`
                    : "0 kr";
                return (
                  <li
                    key={p.userId}
                    className="flex items-center justify-between gap-4 py-2.5 text-sm"
                  >
                    <span className="text-ink">{p.name}</span>
                    <span
                      className={`font-mono whitespace-nowrap ${
                        amount > 0 ? "text-brand" : amount < 0 ? "text-signal" : "text-muted"
                      }`}
                    >
                      {text}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {/* Gem */}
      <div className="space-y-3">
        {message && (
          <div
            className={`rounded-lg px-4 py-3 text-sm border ${
              message.type === "success"
                ? "bg-brand-tint border-brand-tintBorder text-brand-text"
                : "bg-signal-soft border-[#eed7d0] text-signal"
            }`}
          >
            {message.text}
          </div>
        )}
        <button
          onClick={save}
          disabled={saving}
          className="btn-primary w-full sm:w-auto"
        >
          {saving ? "Gemmer..." : "Gem"}
        </button>
      </div>
    </div>
  );
}
