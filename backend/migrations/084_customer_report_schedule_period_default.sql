-- P5-Nachbesserung: gültiger Standard-Zeitraum für automatisierte Berichte.
--
-- Migration 083 legte für period_mode den Standard 'previous_period' an, der
-- nicht in der zugehörigen CHECK-Liste enthalten ist. Ein INSERT ohne
-- explizites period_mode wäre damit abgelehnt worden. Der Standard wird
-- additiv auf den fachlich richtigen Tagesbericht-Zeitraum korrigiert.
ALTER TABLE public.customer_report_schedules
  ALTER COLUMN period_mode SET DEFAULT 'previous_day';
