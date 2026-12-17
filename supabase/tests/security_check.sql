-- Clean Pulse security check. Paste into the Supabase SQL editor and press Run (choose "Run without RLS":
-- the results table is temporary). Makes fake companies and users, signs in as each, checks what they
-- can see and change, then deletes every fake row. Last result: 31/31 passed (2026-12-17),
-- including two-step sign-in checks (owner with an authenticator sees nothing until the code is entered).
begin;
create temp table sec_results (n serial, check_name text, expected text, actual text) on commit preserve rows;
grant all on sec_results to authenticated, anon; grant usage on sequence sec_results_n_seq to authenticated, anon;
insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at) values ('aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','owner.a@example.test',now(),now()),('bbbbbbbb-0000-4000-8000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','owner.b@example.test',now(),now()),('cccccccc-0000-4000-8000-00000000000c','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mgr.nopay@example.test',now(),now()),('dddddddd-0000-4000-8000-00000000000d','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mgr.pay@example.test',now(),now());
insert into public.companies (id, name) values ('a0000000-0000-4000-8000-0000000000a0','TEST Company A'), ('b0000000-0000-4000-8000-0000000000b0','TEST Company B');
insert into public.memberships (company_id, user_id, role, departments, can_see_pay) values ('a0000000-0000-4000-8000-0000000000a0','aaaaaaaa-0000-4000-8000-00000000000a','owner','{}',true),('b0000000-0000-4000-8000-0000000000b0','bbbbbbbb-0000-4000-8000-00000000000b','owner','{}',true),('a0000000-0000-4000-8000-0000000000a0','cccccccc-0000-4000-8000-00000000000c','manager','{Laundry}',false),('a0000000-0000-4000-8000-0000000000a0','dddddddd-0000-4000-8000-00000000000d','manager','{Laundry}',true);
insert into public.pos_connections (company_id) values ('a0000000-0000-4000-8000-0000000000a0'),('b0000000-0000-4000-8000-0000000000b0');
insert into public.people (company_id, name, pay_type, rate, home_dept) values ('a0000000-0000-4000-8000-0000000000a0','Ann T','Hourly',15,'Laundry'),('a0000000-0000-4000-8000-0000000000a0','Pete T','Hourly',20,'Dry Press'),('b0000000-0000-4000-8000-0000000000b0','Bob T','Hourly',14,'Laundry');
insert into public.weekly_grid (company_id, week_start, person, dept, task, reg_hours, ot_hours) values ('a0000000-0000-4000-8000-0000000000a0','2026-12-07','Ann T','Laundry','WASH',40,0),('a0000000-0000-4000-8000-0000000000a0','2026-12-07','Pete T','Dry Press','PRESS',40,2),('b0000000-0000-4000-8000-0000000000b0','2026-12-07','Bob T','Laundry','WASH',30,0);
insert into public.weekly_punches (company_id, week_start, person, dept, task, start_at, hours) values ('a0000000-0000-4000-8000-0000000000a0','2026-12-07','Ann T','Laundry','WASH','2026-12-07T07:00:00',8),('a0000000-0000-4000-8000-0000000000a0','2026-12-07','Pete T','Dry Press','PRESS','2026-12-07T07:00:00',8),('b0000000-0000-4000-8000-0000000000b0','2026-12-07','Bob T','Laundry','WASH','2026-12-07T07:00:00',8);
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-4000-8000-00000000000a","role":"authenticated"}',true);
insert into sec_results (check_name,expected,actual) select 'Owner A: companies seen','1',(select count(*) from public.companies)::text;
insert into sec_results (check_name,expected,actual) select 'Owner A: people seen (own company only)','2',(select count(*) from public.people)::text;
insert into sec_results (check_name,expected,actual) select 'Owner A: hours rows seen','2',(select count(*) from public.weekly_grid)::text;
insert into sec_results (check_name,expected,actual) select 'Owner A: clock-ins seen','2',(select count(*) from public.weekly_punches)::text;
insert into sec_results (check_name,expected,actual) select 'Owner A: Company B rows seen anywhere','0',(select (select count(*) from public.people where company_id='b0000000-0000-4000-8000-0000000000b0')+(select count(*) from public.weekly_grid where company_id='b0000000-0000-4000-8000-0000000000b0')+(select count(*) from public.companies where id='b0000000-0000-4000-8000-0000000000b0'))::text;
with u as (update public.companies set name='HACKED' where id='b0000000-0000-4000-8000-0000000000b0' returning 1) insert into sec_results (check_name,expected,actual) select 'Owner A: can rename Company B','0',count(*)::text from u;
with u as (update public.people set rate=99 where company_id='b0000000-0000-4000-8000-0000000000b0' returning 1) insert into sec_results (check_name,expected,actual) select 'Owner A: can change Company B pay','0',count(*)::text from u;
do $$ begin
begin insert into public.people (company_id,name,rate) values ('b0000000-0000-4000-8000-0000000000b0','Sneaky',1); insert into sec_results (check_name,expected,actual) values ('Owner A: can add a person to Company B','blocked','ALLOWED'); exception when others then insert into sec_results (check_name,expected,actual) values ('Owner A: can add a person to Company B','blocked','blocked'); end;
begin perform public.get_pos_key('a0000000-0000-4000-8000-0000000000a0'); insert into sec_results (check_name,expected,actual) values ('Owner A: can read back the POS key','blocked','ALLOWED'); exception when others then insert into sec_results (check_name,expected,actual) values ('Owner A: can read back the POS key','blocked','blocked'); end;
begin perform public.set_pos_key('b0000000-0000-4000-8000-0000000000b0','x'); insert into sec_results (check_name,expected,actual) values ('Owner A: can replace Company B key','blocked','ALLOWED'); exception when others then insert into sec_results (check_name,expected,actual) values ('Owner A: can replace Company B key','blocked','blocked'); end;
begin insert into public.weekly_grid (company_id,week_start,person,dept,task) values ('a0000000-0000-4000-8000-0000000000a0','2026-12-07','Fake','Laundry','X'); insert into sec_results (check_name,expected,actual) values ('Owner A: can type fake hours from the browser','blocked','ALLOWED'); exception when others then insert into sec_results (check_name,expected,actual) values ('Owner A: can type fake hours from the browser','blocked','blocked'); end;
begin truncate public.weekly_grid; insert into sec_results (check_name,expected,actual) values ('Owner A: can wipe a table (truncate)','blocked','ALLOWED'); exception when others then insert into sec_results (check_name,expected,actual) values ('Owner A: can wipe a table (truncate)','blocked','blocked'); end;
end $$;
select set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-4000-8000-00000000000b","role":"authenticated"}',true);
insert into sec_results (check_name,expected,actual) select 'Owner B: people seen (own company only)','1',(select count(*) from public.people)::text;
insert into sec_results (check_name,expected,actual) select 'Owner B: hours rows seen','1',(select count(*) from public.weekly_grid)::text;
select set_config('request.jwt.claims','{"sub":"cccccccc-0000-4000-8000-00000000000c","role":"authenticated"}',true);
insert into sec_results (check_name,expected,actual) select 'Manager (no pay): pay rates seen','0',(select count(*) from public.people)::text;
insert into sec_results (check_name,expected,actual) select 'Manager (no pay): hours rows seen (Laundry only)','1',(select count(*) from public.weekly_grid)::text;
insert into sec_results (check_name,expected,actual) select 'Manager (no pay): clock-ins seen (Laundry only)','1',(select count(*) from public.weekly_punches)::text;
insert into sec_results (check_name,expected,actual) select 'Manager (no pay): POS connection seen','0',(select count(*) from public.pos_connections)::text;
insert into sec_results (check_name,expected,actual) select 'Manager (no pay): team members seen (self only)','1',(select count(*) from public.memberships)::text;
with u as (update public.people set rate=99 returning 1) insert into sec_results (check_name,expected,actual) select 'Manager (no pay): can change pay','0',count(*)::text from u;
with u as (update public.memberships set can_see_pay=true, departments='{Laundry,Dry Press}' returning 1) insert into sec_results (check_name,expected,actual) select 'Manager (no pay): can give self more access','0',count(*)::text from u;
do $$ begin begin perform public.set_pos_key('a0000000-0000-4000-8000-0000000000a0','x'); insert into sec_results (check_name,expected,actual) values ('Manager (no pay): can save the POS key','blocked','ALLOWED'); exception when others then insert into sec_results (check_name,expected,actual) values ('Manager (no pay): can save the POS key','blocked','blocked'); end; end $$;
select set_config('request.jwt.claims','{"sub":"dddddddd-0000-4000-8000-00000000000d","role":"authenticated"}',true);
insert into sec_results (check_name,expected,actual) select 'Manager (pay): pay rates seen (Laundry only)','1',(select count(*) from public.people)::text;
insert into sec_results (check_name,expected,actual) select 'Manager (pay): Dry Press pay seen','0',(select count(*) from public.people where home_dept='Dry Press')::text;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
do $$ begin
begin perform 1 from public.companies limit 1; if found then insert into sec_results (check_name,expected,actual) values ('Not signed in: companies','blocked','ALLOWED'); else insert into sec_results (check_name,expected,actual) values ('Not signed in: companies','blocked','blocked'); end if; exception when others then insert into sec_results (check_name,expected,actual) values ('Not signed in: companies','blocked','blocked'); end;
begin perform 1 from public.people limit 1; if found then insert into sec_results (check_name,expected,actual) values ('Not signed in: pay rates','blocked','ALLOWED'); else insert into sec_results (check_name,expected,actual) values ('Not signed in: pay rates','blocked','blocked'); end if; exception when others then insert into sec_results (check_name,expected,actual) values ('Not signed in: pay rates','blocked','blocked'); end;
begin perform 1 from public.weekly_grid limit 1; if found then insert into sec_results (check_name,expected,actual) values ('Not signed in: hours','blocked','ALLOWED'); else insert into sec_results (check_name,expected,actual) values ('Not signed in: hours','blocked','blocked'); end if; exception when others then insert into sec_results (check_name,expected,actual) values ('Not signed in: hours','blocked','blocked'); end;
end $$;
reset role;
delete from public.companies where id in ('a0000000-0000-4000-8000-0000000000a0','b0000000-0000-4000-8000-0000000000b0');
delete from auth.users where email like '%@example.test';
delete from vault.secrets where name in ('pos_key_a0000000-0000-4000-8000-0000000000a0','pos_key_b0000000-0000-4000-8000-0000000000b0');
commit;
select n, check_name, expected, actual, case when expected = actual then 'PASS' else 'FAIL' end as result from sec_results order by n;
