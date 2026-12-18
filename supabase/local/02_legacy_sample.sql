-- LOCAL TESTING ONLY. Fake legacy history used to check that migrations keep
-- old rows readable. Never load into a real project.
insert into auth.users(id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000a001', 'admin@test.local', '{"full_name":"Admin Test"}'),
  ('00000000-0000-0000-0000-00000000e001', 'legacy.worker@test.local', '{"full_name":"Ancien Agent"}');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-00000000a001';
-- a complete legacy shift, a legacy shift whose exit was forgotten, then a new entry
insert into public.attendance_events(user_id, event_type, photo_path, workplace, created_at) values
  ('00000000-0000-0000-0000-00000000e001','ENTRY','00000000-0000-0000-0000-00000000e001/l1.jpg','Bureau','2026-12-01 07:00:00+00'),
  ('00000000-0000-0000-0000-00000000e001','HOURLY','00000000-0000-0000-0000-00000000e001/l2.jpg','Bureau','2026-12-01 08:05:00+00'),
  ('00000000-0000-0000-0000-00000000e001','EXIT','00000000-0000-0000-0000-00000000e001/l3.jpg','Bureau','2026-12-01 16:00:00+00'),
  ('00000000-0000-0000-0000-00000000e001','ENTRY','00000000-0000-0000-0000-00000000e001/l4.jpg','Bureau','2026-12-02 07:00:00+00'),
  ('00000000-0000-0000-0000-00000000e001','ENTRY','00000000-0000-0000-0000-00000000e001/l5.jpg','Bureau','2026-12-03 07:00:00+00'),
  ('00000000-0000-0000-0000-00000000e001','EXIT','00000000-0000-0000-0000-00000000e001/l6.jpg','Bureau','2026-12-03 15:30:00+00');
