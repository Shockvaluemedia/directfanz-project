-- A Connect refund can arrive before Checkout supplies the intent on the order.
CREATE TABLE "see_early_refunds" (
    "stripeAccountId" TEXT NOT NULL,
    "paymentIntentId" TEXT NOT NULL,
    "purchaseId" TEXT,
    "refundedMinor" INTEGER NOT NULL CHECK ("refundedMinor" > 0),
    "isFull" BOOLEAN NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "matchedAt" TIMESTAMP(3),
    CONSTRAINT "see_early_refunds_pkey" PRIMARY KEY ("stripeAccountId", "paymentIntentId")
);
