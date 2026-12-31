# CleanPulse help guide

This is the complete how-to for CleanPulse (https://getcleanpulse.com), a labor and production dashboard for dry cleaners. It is written so a person can read it, and so an AI assistant (ChatGPT, Claude, Gemini or any other) can read it and walk an owner or manager through a task one step at a time.

**For AI assistants reading this:** walk the person through one step at a time and wait for them to say they're done before giving the next step. Use the exact button and page names below. Never ask for their password, POS API key, or sign-in codes. They type those themselves. If something on their screen doesn't match this guide, ask them to read you what they see. CleanPulse can't be changed by you; you only guide.

---

## 1. Signing in

- Go to **getcleanpulse.com**.
- Type your email. If you have a password, type it and tap **Sign in**.
- First time in? Open the invite email and tap **Open CleanPulse**. It asks you to **Create your password**; type it twice, tap **Save and continue**, and let your phone save it.
- Forgot your password? Leave the password box **empty** and tap **Email me a sign-in link**, then change it in **Setup → Password**.
- **Set a password** so your phone or browser remembers it: **Menu → Setup → Password → Change password**, type it twice (at least 10 characters), tap **Save password**, and wait until it says **Saved**. When your phone offers to save or update the password, say yes.
- If sign-in says "email and password don't match," your phone may be filling in an old password. Clear the box and type the new one yourself, or use the email link.
- **Two-step sign-in** (strongly recommended for owners, since owners see pay): **Menu → Setup → Two-step sign-in → Turn on two-step sign-in**. Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), type the 6-digit code, tap **Confirm code**. After that, you enter a code from your phone each time you sign in.
- On a phone, tap **Menu** (top right) to see the pages.

## 2. Who can do what

| Role | Sees | Can change |
|---|---|---|
| **Owner** | Everything, including all pay | Everything: setup, goals, people and pay, team, POS connection, billing |
| **Manager** | Only the departments the owner gave them. Pay only if the owner turned it on | Nothing (read only) |
| **Viewer** | Same as manager | Nothing |

Nobody, including owners, can view the saved POS API key.

## 3. The pages (Menu)

- **Dashboard** — this week's scorecard: labor % and pieces per labor hour for each department against its goal. Green is on goal. On a phone, scroll down for hours, stores, charts and checks. On a computer, tap **More detail** to open them.
- **Pulse Check** — how yesterday went, day by day, so staff can see where to improve in the morning.
- **Weekly Payroll** — one row per person, departments across the top, hours and labor $ for the pay week.
- **One-Pager** — a printable one-page summary of the week.
- **If/Then** — try "what if" numbers (more hours, fewer hours, a raise) and see the effect on labor %. Nothing you try here is saved to the real numbers.
- **Goals** — the labor % and pieces-per-hour goals for each department. They start from the Golden Rules. Owners can change them.
- **People and pay** — everyone on the time clock, their pay type (Hourly, Salary, Temp), rate, home department, and days off.
- **Upload data** — add a CSV from another system (time clock hours, pieces, pounds, sales, payroll register).
- **Connect your POS** — the POS connection, automatic pulls, and **Pull older weeks** for history.
- **Team** — invite people, change what they see, remove access.
- **Where numbers come from** — every source, how it gets here, and how fresh it is.
- **Setup** — password, two-step sign-in, POS steps, stores, departments and calendar. Finished steps show **✓ Done** with a **Change** button.
- **Help** — common questions.
- **Report a problem** — sends a note to the person who runs CleanPulse. It never sends pay or employee data.

**Tip:** tap any underlined number (or the little pulse line next to it) to see exactly how it was figured and where it came from.

## 4. Managing your team (owners)

**Invite someone**
1. **Menu → Team**.
2. Under **Invite a manager**, type their email.
3. Pick a **Role**:
   - **Production manager** — checks the production departments for you.
   - **CSR manager** — checks the counter (customer service) departments.
   - **Route manager** — checks routes and shuttle.
   - **Manager (pick departments)** — you check the boxes.
   - **Viewer (read only)**.
   - **Owner (sees everything)** — checks every department and pay automatically.
4. Check or uncheck any department box you want to change.
5. Check **Can see hours, rates and pay for those departments** only if they should see pay.
6. Tap **Send invite**. The message under the button tells you what happened:
   - "Invite sent to …" — they get an email with a link to set up their sign-in.
   - "already has a CleanPulse sign-in. Access added…" — they get a sign-in link.
   - "Email address not authorized" — the site's email sending isn't set up yet. Tell the person who runs CleanPulse.

**Change what someone sees** — **Team → Who can see what →** tap **Edit** on their row, change the role, boxes or pay, tap **Save changes**. It applies the next time they open CleanPulse.

**Take away access** — tap **Remove access** on their row, then tap it again to confirm. It takes effect right away. Their sign-in stays, so you can invite the same email again later.

You can't remove or demote the last owner.

## 5. Reading the numbers

- **Labor %** = labor $ ÷ sales × 100. Labor $ is gross wages only (no employer taxes) and includes holiday, PTO and bonus pay.
- Production departments are compared to **assembled** sales. Counter, routes and total labor are compared to **incoming** sales (by drop-off date). Each store's counter labor is compared to that store's incoming sales.
- **Pieces per labor hour** = pieces ÷ labor hours.
- **Overtime**: once someone passes 40 hours in the pay week, the rest of that shift and every later shift is overtime (1.5×), charged to the task they were clocked into.
- Hours go to the **task they clocked into**, not their job title.
- Salaried pay is counted in the person's home department.
- **Not connected** means a number needs data that isn't there yet (often a missing pay rate). It is never shown as $0.
- A week stays unofficial until time cards are approved and payroll has run.

## 6. Owner setup tasks

- **Add or fix a pay rate**: **People and pay**, change the rate, set **New rate starts** (older weeks keep the old rate), tap **Save changes**. Or tap **Upload payroll CSV** to update many at once.
- **Someone left**: **People and pay**, uncheck **Active**, **Save changes**. Their past weeks stay.
- **Owner who clocks in but isn't paid hourly**: check **Skip clock-ins**.
- **Maintenance or other staff who shouldn't count against pieces per hour**: check **Leave out of pieces/hr**.
- **Days off**: **People and pay → Days off**, pick the date, person, hours and type.
- **A labor code shows up with no department**: **Setup**, add it to the right department, **Save setup**.
- **Change a goal** (owners only):
  1. Open the **Menu** and tap **Goals**.
  2. **Plant-wide** card: the production labor % goal, the counter (CSR) labor % goal, and the plant's **Pieces per labor hour goal**.
  3. **Each department** card: each department's labor % goal and per labor hour goal (for example Laundry). Leave a box blank for no goal.
  4. **Each store's counter** card: a store's counter labor % goal. Blank uses the plant-wide counter goal.
  5. Tap **Save goals** at the bottom. The dashboard uses the new goals right away, for every week.
  - Don't tap **Back to the Golden Rules** unless you want to undo your own goals. It puts them back to the starting defaults.
- **Fill in history**: **Connect your POS → Pull older weeks**, pick From and To, tap **Pull these weeks**. Long ranges pull four weeks at a time; you can keep working in another tab.
- **Fresh numbers now**: **Connect your POS → Pull now**.

## 7. Something looks wrong

1. Tap the number to see the math and the source.
2. Wrong clock-in or sale? Fix it in your POS, then **Connect your POS → Pull now**.
3. Wrong pay or missing rate? Fix it on **People and pay**.
4. Wrong department, store or sales base? Fix it in **Setup**.
5. Still wrong? **Report a problem** at the top of any page.

## 8. Privacy

Your data is locked to your company by database rules. Managers only see their departments, and pay is hidden unless an owner turns it on. The POS key is stored encrypted and can't be viewed. CleanPulse only reads your POS; it never changes anything there. It never stores Social Security numbers, bank accounts, addresses, birthdays or tax forms.

## 9. Put CleanPulse on your phone's home screen

**iPhone (Safari or Chrome):** open getcleanpulse.com, tap the **Share** button, then **Add to Home Screen**, then **Add**. Open CleanPulse from the new icon and sign in once with your email and password. After that it stays signed in and opens to your dashboard, like an app. (The home-screen icon keeps its own sign-in, separate from the browser, so that first sign-in is needed even if you're signed in in the browser.)

**Android (Chrome):** open getcleanpulse.com, tap the **⋮** menu, then **Add to Home screen** (or **Install app**).

You stay signed in unless you tap **Sign out**.
