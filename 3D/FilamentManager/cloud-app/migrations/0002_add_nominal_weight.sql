-- Add nominal_weight_g to decouple factory spool capacity (for AMS remain% conversion)
-- from initial_weight_g (actual initial inventory weight at intake, dynamically back-propagated).
ALTER TABLE spools ADD COLUMN nominal_weight_g REAL NOT NULL DEFAULT 1000.0;

UPDATE spools
SET nominal_weight_g = CASE
  WHEN initial_weight_g IN (250, 500, 1000, 2000) THEN initial_weight_g
  ELSE 1000.0
END;
