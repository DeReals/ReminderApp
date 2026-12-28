# Daymark

A responsive to-do app built with React, TypeScript, Vite, and Supabase. It includes email/password accounts, private task storage, priorities, categories, due dates, search, filters, a month calendar, and Web Push task reminders.

## Get started

1. Create a Supabase project.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env` from the project's API settings. The existing `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` names are also supported.
3. In the Supabase SQL Editor, run `20261031000000_create_tasks.sql`, `20261101220000_create_task_subtasks.sql`, `20261031223000_create_study_reminders.sql`, `20261031230000_add_spaced_repetition.sql`, `20261031233000_create_discipline_coach.sql`, `20261031234000_enable_discipline_commitment_delete.sql`, `20261105170000_add_study_reminder_completion.sql`, `20261108205000_add_study_reminder_end_time.sql`, `20261111214000_scope_study_availability_to_current_week.sql`, `20261128083600_harden_discipline_coach.sql`, `20261224000000_add_task_web_push.sql`, `20261227000000_create_personal_finance.sql`, `20261228000000_add_finance_planning.sql`, `20261229000000_add_debt_planning.sql`, `20261230000000_add_finance_insights.sql`, and `20261231000000_add_finance_growth.sql` in that order. The older study-card migration is no longer needed; if you already ran it, its table is left untouched and the app no longer uses it.
4. Install dependencies and start the app:

   ```sh
   npm install
   npm run dev
   ```

5. Open the local URL printed by Vite and create an account. If email confirmation is enabled in Supabase Auth, confirm the signup email before signing in.

The migrations enable Row Level Security and scope task, study-reminder, and discipline-coach operations to their owner. They can be safely run again. Study reminders can be marked complete per scheduled day; completing a spaced review also schedules its next interval, using 1 day, 3 days, 1 week, 3 weeks, 6 weeks, 3 months, 6 months, and 1 year intervals. The discipline coach lets you define small minimum actions, weekly cues, daily check-ins, and follow-through streaks.

The finance area provides private accounts, transactions, categories/subcategories, splits, tags, and receipt uploads. Monetary amounts are stored as integer cents; transfers between owned accounts are excluded from income and expense totals. Run the focused money-calculation tests with `node --test src/finance/money.test.ts` on a Node.js release with built-in TypeScript stripping.

Finance planning includes monthly or custom-cycle category budgets with threshold alerts, recurring paycheck and bill due reminders, and savings goals with manual or scheduled monthly contributions. Scheduled goal contributions are recorded in the goal tracker when the app is opened after their due date; they do not move funds between accounts.

The debt planner compares avalanche, snowball, custom-order, and minimum-only payoff scenarios; it models APR and promotional expiration, minimums and rolled-over payments, card utilization, interest estimates, round-ups, and a one-off snowflake payment. Simulator settings do not change real account or transaction data.

Finance insights add six-month cash-flow and category charts, date/amount/merchant/category/account transaction search across the loaded history, safe-to-spend estimates, scheduled 30/60/90-day cash forecasts, low-balance and spending alerts, and local what-if scenarios. Debt due days can be set on each debt account; select a liquid payment account to include its minimum-payment cash outflow in forecasts. Forecasts are deterministic and include known scheduled transactions, recurring items, and debt minimums; they do not estimate interest or change real account data.

Finance growth tools calculate emergency-fund coverage from savings balances and the trailing essential-expense average, show six-month net-worth/assets/liabilities trends, flag liquid cash above a configurable threshold, and split surplus into debt, emergency savings, and investing recommendations. Sweep rules suggest transfers only; each transfer requires explicit confirmation. Mark expense categories as essential in the Categories dialog.

Task Web Push notifications are sent at a task's due time, including when Daymark is closed. To configure delivery:

1. Generate a VAPID key pair with `npx web-push generate-vapid-keys`. Add the public key to your app's `.env` as `VITE_VAPID_PUBLIC_KEY=...`.
2. Deploy the dispatcher with `supabase functions deploy task-push-dispatch`. Generate a long random cron secret (for example, `openssl rand -hex 32`) and set the function secrets:

   ```sh
   supabase secrets set \
     VAPID_PUBLIC_KEY="<public-key>" \
     VAPID_PRIVATE_KEY="<private-key>" \
     VAPID_SUBJECT="mailto:you@example.com" \
     TASK_PUSH_CRON_SECRET="<random-secret>"
   ```

3. In Supabase, enable the `pg_cron` and `pg_net` extensions. In the SQL Editor, store the project URL and the same cron secret using `vault.create_secret`:

   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co', 'daymark_supabase_url');
   select vault.create_secret('<TASK_PUSH_CRON_SECRET>', 'task_push_cron_secret');
   ```

4. Schedule the dispatcher to run once a minute:

   ```sql
   select cron.schedule(
     'task-push-dispatch-every-minute',
     '* * * * *',
     $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'daymark_supabase_url') || '/functions/v1/task-push-dispatch',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'task_push_cron_secret')
       ),
       body := '{}'::jsonb
     );
     $$
   );
   ```

5. Restart the app, sign in over HTTPS (or localhost), and click the bell to enable notifications. Browser permission is required. Do not put a VAPID private key, cron secret, or Supabase service-role key in the browser environment.

## Build

```sh
npm run build
```
