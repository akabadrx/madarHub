import { test } from "node:test";
import assert from "node:assert/strict";
import { getMembershipPaymentStatus, onBillingDay } from "./membership";

const d = (s: string) => new Date(`${s}T00:00:00`);
const ymd = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const monthly = { billingType: "monthly", price: 100000 };
const due = (lastPaid: string, billingDay?: number | null) =>
  ymd(getMembershipPaymentStatus(monthly, d(lastPaid), 0, d("2026-12-06"), billingDay)!.nextPaymentDate);

test("without a billing day the due date is a month after the last payment", () => {
  assert.equal(due("2026-11-06"), "2026-12-06");
  assert.equal(due("2026-11-06", null), "2026-12-06");
});

test("a billing day keeps the due date on that day, paid early or late", () => {
  assert.equal(due("2026-11-06", 14), "2026-12-14"); // Eunice: paid 8 days early
  assert.equal(due("2026-11-14", 14), "2026-12-14");
  assert.equal(due("2026-11-25", 14), "2026-12-14"); // paid 11 days late
  assert.equal(due("2026-11-28", 1), "2027-01-01");
});

test("short months use their last day", () => {
  assert.equal(ymd(onBillingDay(d("2027-02-27"), 31)), "2027-02-28");
  assert.equal(ymd(onBillingDay(d("2026-11-30"), 31)), "2026-11-30");
});

test("the status follows the billing day", () => {
  const info = getMembershipPaymentStatus(monthly, d("2026-11-06"), 0, d("2026-12-10"), 14)!;
  assert.equal(info.status, "Active");
  assert.equal(info.dueAmount, 0);
});
