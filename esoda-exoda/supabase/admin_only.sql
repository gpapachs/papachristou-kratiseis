-- ΕΣΟΔΑ–ΕΞΟΔΑ: πρόσβαση ΜΟΝΟ στους διαχειριστές της εφαρμογής Κρατήσεις (staff.role = 'admin').
-- Αλλάζει όλους τους κανόνες ανάγνωσης στους πίνακες fin_* από «κάθε συνδεδεμένος» σε public.is_admin().
do $$
declare p record;
begin
  for p in
    select schemaname, tablename, policyname from pg_policies
    where schemaname = 'public' and tablename like 'fin\_%' and cmd = 'SELECT'
  loop
    execute format('alter policy %I on %I.%I using (public.is_admin())', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

-- έλεγχος: όλοι οι κανόνες πρέπει να γράφουν is_admin()
select tablename, policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename like 'fin\_%' order by 1, 2;
