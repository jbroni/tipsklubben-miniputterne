-- Season accounting: fines on seasons, joint-coupon payout on group_coupons,
-- and per-member individual coupon payouts.

-- Add fine columns to seasons (all NUMERIC(10,2), default 0)
ALTER TABLE seasons
ADD COLUMN fine_lpl NUMERIC(10,2) NOT NULL DEFAULT 0,
ADD COLUMN fine_round_fedt NUMERIC(10,2) NOT NULL DEFAULT 0,
ADD COLUMN fine_total_fedt NUMERIC(10,2) NOT NULL DEFAULT 0,
ADD COLUMN fine_placement NUMERIC(10,2) NOT NULL DEFAULT 0;

-- Add payout column to group_coupons (nullable until the payout is known)
ALTER TABLE group_coupons
ADD COLUMN payout NUMERIC(10,2);

-- Create coupon_payouts table
CREATE TABLE coupon_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  -- timestamp(3) matches Prisma's default native mapping for DateTime on
  -- PostgreSQL; using timestamptz here would show up as drift on migrate diff.
  created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp(3) NOT NULL,
  CONSTRAINT fk_coupon_payouts_round_id FOREIGN KEY (round_id)
    REFERENCES rounds (id) ON DELETE CASCADE,
  CONSTRAINT fk_coupon_payouts_user_id FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT uq_coupon_payouts_round_id_user_id UNIQUE (round_id, user_id)
);

-- Index for lookups by user
CREATE INDEX idx_coupon_payouts_user_id ON coupon_payouts (user_id);

-- Enable Row Level Security (no policies, per project convention)
ALTER TABLE coupon_payouts ENABLE ROW LEVEL SECURITY;
