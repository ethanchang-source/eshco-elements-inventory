-- invoice_items: allow overriding the display unit per line item (e.g. drum/pail for
-- raw materials sold in bulk containers instead of the base mL unit), plus the
-- manually-entered weight (kg) per container, used only for display on the invoice/PDF.
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS unit text;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS weight_per_unit_kg numeric;
