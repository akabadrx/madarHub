-- Fixed day of the month a subscription is due on; null keeps the old rule.
ALTER TABLE "Subscription" ADD COLUMN "billingDay" INTEGER;
