// Read-only access to the CRM's tables.
//
// The CRM owns these tables and their migrations, so they are not modelled in
// this project's schema.prisma. Reaching them through parameterised raw queries
// keeps that ownership boundary explicit: this app can read a member's own
// record, and can never migrate, alter or drop anything belonging to the CRM.
//
// Tables are qualified with public. because this app's own DATABASE_URL points
// at the separate `membership` schema, which is not on its search_path.

import { getDb } from "@/lib/db";

/** Statuses the CRM treats as an ongoing membership. */
const ACTIVE_MEMBER_STATUSES = ["Paid Monthly", "Active Member"];

export type CrmLead = {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  status: string;
  interest: string | null;
};

export type CrmPayment = {
  id: string;
  amount: number;
  paymentMethod: string;
  paymentDate: Date;
  packageName: string | null;
  /** What the subscription this payment renewed is called, if it has a label. */
  subscriptionLabel: string | null;
};

/**
 * One of the member's active subscriptions. A member can hold several — one
 * per business, say — each with its own plan and due date.
 */
export type CrmSubscription = {
  id: string;
  label: string | null;
  packageName: string | null;
  /** Null for a plan that cannot be bought online (no slug, or inactive). */
  packageSlug: string | null;
  price: number | null;
  billingType: string | null;
  startDate: Date;
  lastPaymentDate: Date | null;
  lastPaymentAmount: number | null;
  billingDay: number | null;
};

export type CrmPackage = {
  billingType: string;
  price: number;
  name: string;
};

export type CrmCatalogPackage = {
  slug: string;
  name: string;
  price: number;
  billingType: string;
  description: string | null;
};

/**
 * Finds the CRM Lead for a normalised phone number.
 *
 * Phone is the fallback identifier, not the primary one — see findLeadByEmail.
 * It exists because every member predating email collection is only reachable
 * by number.
 */
export async function findLeadByPhone(normalizedPhone: string): Promise<CrmLead | null> {
  const rows = await getDb().$queryRaw<CrmLead[]>`
    SELECT id, name, phone, email, status, interest
    FROM public."Lead"
    WHERE phone = ${normalizedPhone}
    ORDER BY "updatedAt" DESC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function getLead(leadId: string): Promise<CrmLead | null> {
  const rows = await getDb().$queryRaw<CrmLead[]>`
    SELECT id, name, phone, email, status, interest
    FROM public."Lead"
    WHERE id = ${leadId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export function isActiveMember(status: string): boolean {
  return ACTIVE_MEMBER_STATUSES.includes(status);
}

/** The member's payments, newest first. */
export async function getPayments(leadId: string, limit = 12): Promise<CrmPayment[]> {
  return getDb().$queryRaw<CrmPayment[]>`
    SELECT p.id, p.amount, p."paymentMethod", p."paymentDate", pkg.name AS "packageName",
           s.label AS "subscriptionLabel"
    FROM public."Payment" p
    LEFT JOIN public."Package" pkg ON pkg.id = p."packageId"
    LEFT JOIN public."Subscription" s ON s.id = p."subscriptionId"
    WHERE p."leadId" = ${leadId}
    ORDER BY p."paymentDate" DESC
    LIMIT ${limit}
  `;
}

/**
 * The member's active subscriptions, oldest first, each with the latest payment
 * booked against it — which is what sets that subscription's due date.
 */
export async function getSubscriptions(leadId: string): Promise<CrmSubscription[]> {
  return getDb().$queryRaw<CrmSubscription[]>`
    SELECT s.id, s.label, s."startDate", s."billingDay",
           pkg.name AS "packageName",
           CASE WHEN pkg.active THEN pkg.slug END AS "packageSlug",
           pkg.price, pkg."billingType",
           lp."paymentDate" AS "lastPaymentDate", lp.amount AS "lastPaymentAmount"
    FROM public."Subscription" s
    LEFT JOIN public."Package" pkg ON pkg.id = s."packageId"
    LEFT JOIN LATERAL (
      SELECT p."paymentDate", p.amount
      FROM public."Payment" p
      WHERE p."subscriptionId" = s.id
      ORDER BY p."paymentDate" DESC
      LIMIT 1
    ) lp ON true
    WHERE s."leadId" = ${leadId} AND s.status = 'active'
    ORDER BY s."createdAt" ASC
  `;
}

/**
 * The package to bill this member on: whatever their most recent payment was
 * for, falling back to the package staff suggested on the lead.
 *
 * Only used for a member with no subscription on record; anyone with one is
 * billed on that subscription's plan instead (see getSubscriptions).
 */
export async function getCurrentPackage(leadId: string): Promise<CrmPackage | null> {
  const rows = await getDb().$queryRaw<CrmPackage[]>`
    SELECT pkg."billingType", pkg.price, pkg.name
    FROM public."Payment" p
    JOIN public."Package" pkg ON pkg.id = p."packageId"
    WHERE p."leadId" = ${leadId}
    ORDER BY p."paymentDate" DESC
    LIMIT 1
  `;
  if (rows[0]) return rows[0];

  const suggested = await getDb().$queryRaw<CrmPackage[]>`
    SELECT pkg."billingType", pkg.price, pkg.name
    FROM public."Lead" l
    JOIN public."Package" pkg ON pkg.id = l."suggestedPackageId"
    WHERE l.id = ${leadId}
    LIMIT 1
  `;
  return suggested[0] ?? null;
}

/** Active packages a member can buy, cheapest first. Slug-less rows cannot be
 * checked out (the checkout is addressed by slug), so they are excluded. */
export async function getActivePackages(): Promise<CrmCatalogPackage[]> {
  return getDb().$queryRaw<CrmCatalogPackage[]>`
    SELECT slug, name, price, "billingType", description
    FROM public."Package"
    WHERE active = true AND slug IS NOT NULL
    ORDER BY price ASC
  `;
}

/** One active package by slug, used to validate a checkout request. */
export async function getPackageBySlug(slug: string): Promise<CrmCatalogPackage | null> {
  const rows = await getDb().$queryRaw<CrmCatalogPackage[]>`
    SELECT slug, name, price, "billingType", description
    FROM public."Package"
    WHERE slug = ${slug} AND active = true
    LIMIT 1
  `;
  return rows[0] ?? null;
}

/**
 * Finds the CRM Lead for an email address. This is the primary way an account
 * is matched to a membership; phone is only consulted when no email matches.
 *
 * Compared case-insensitively because staff enter these by hand.
 */
export async function findLeadByEmail(email: string): Promise<CrmLead | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const rows = await getDb().$queryRaw<CrmLead[]>`
    SELECT id, name, phone, email, status, interest
    FROM public."Lead"
    WHERE lower(email) = ${normalized}
    ORDER BY "updatedAt" DESC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

/**
 * Records the member's email on their CRM Lead when it has none.
 *
 * This is what makes email genuinely primary over time: members matched today
 * by phone become matchable by email tomorrow, and staff get an address they
 * can actually write to. An existing email is never overwritten — staff may
 * have entered it deliberately.
 */
export async function backfillLeadEmail(leadId: string, email: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return;
  await getDb().$executeRaw`
    UPDATE public."Lead"
    SET email = ${normalized}, "updatedAt" = now()
    WHERE id = ${leadId} AND (email IS NULL OR email = '')
  `;
}

/**
 * Records that a portal account is connected to this Lead, so the CRM can show
 * staff who is on the portal without reading the portal's own schema. Set once
 * and left alone, so it reads as "on the portal since".
 */
export async function markLeadPortalLinked(leadId: string): Promise<void> {
  await getDb().$executeRaw`
    UPDATE public."Lead"
    SET "portalLinkedAt" = now()
    WHERE id = ${leadId} AND "portalLinkedAt" IS NULL
  `;
}
