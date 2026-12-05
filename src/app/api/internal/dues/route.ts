import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ACTIVE_MEMBER_STATUSES } from "@/lib/constants";
import { describeBilling } from "@/lib/billing";
import { saleAmountWithVat } from "@/lib/pricing";
import { subscriptionName } from "@/lib/subscriptions";

/**
 * GET /crm/api/internal/dues
 *
 * Every active subscription whose payment is due within 3 days or overdue,
 * for the Madar Hub WhatsApp bot, which sends the reminders and runs the
 * after-grace steps. The CRM stays the only judge of who owes what: a payment
 * booked here moves the due date on, and the subscription drops off this list
 * on the bot's next check. A cancelled subscription drops off too.
 *
 * Guarded by INTERNAL_API_SECRET, like /api/internal/billing.
 */

export const dynamic = "force-dynamic";

const DUE_SOON_DAYS = 3;

export async function GET(req: Request) {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const soon = new Date(now.getTime() + DUE_SOON_DAYS * 86_400_000);
  const db = getDb();
  const subs = await db.subscription.findMany({
    where: { status: "active", lead: { status: { in: [...ACTIVE_MEMBER_STATUSES] } } },
    include: {
      lead: { select: { id: true, name: true, phone: true } },
      package: true,
      priceOverride: true,
      termsAcceptances: { select: { termsVersion: true } },
      payments: { orderBy: { paymentDate: "desc" }, select: { paymentDate: true, amount: true, packageId: true } },
    },
  });

  const dues = subs.flatMap((sub) => {
    const billing = describeBilling(sub, sub.payments, sub.termsAcceptances.map((a) => a.termsVersion), now);
    const info = billing.info;
    if (!info || info.nextPaymentDate > soon) return [];
    const plan = sub.package?.name ?? "";
    return [{
      subscriptionId: sub.id,
      leadId: sub.lead.id,
      name: sub.lead.name,
      phone: sub.lead.phone,
      subscription: subscriptionName(sub),
      package: plan || null,
      virtualAddress: /virtual address|business address/i.test(plan),
      status: info.status,
      dueDate: info.nextPaymentDate.toISOString(),
      // What they pay, VAT included: an override's own total, else the plan price plus VAT.
      amountWithVat: billing.override?.applies ? billing.override.monthlyTotal : saleAmountWithVat(billing.renewalAmount),
    }];
  });

  return NextResponse.json({ dues, portalUrl: process.env.MEMBER_PORTAL_URL || "https://madarorbit.com/membership" });
}
