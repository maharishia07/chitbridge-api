# Error codes (API-STANDARD S14, owner cb-api)

One row per code the API can answer. The table is the master; `docs/error-codes.json` is generated from it (`node tools/error-codes.cjs --write`).
`node tools/error-codes.cjs --check` fails on a duplicate code, an empty cell, a drifted json, or a `code: 'X'` in the code that is not a row.

- `shopkeeper` is the plain sentence a person sees: what happened and what to do, inside the copy budget, no jargon. `PENDING` means the owning area has not written it yet; the ratchet counts PENDING rows down and never up.
- `status` is read from the code that raises it (`varies` when none sits beside the literal). `owner_area` is the file that raises it until the owning area is named. `hint` is `-` until written.
- A code is never reused for another meaning and never deleted: deprecate it. Reuse before add: `node C:/dev/seams.cjs <word>`, then this table.

<!-- codes:start -->
| code | status | title | shopkeeper | hint | fix | owner_area | since |
|---|---|---|---|---|---|---|---|
| ACCESS_REVOKED | 401 | Access revoked | Your access has been removed. | Ask your admin to give it back. | - | auth | 2026-10-31 |
| ACCOUNT_NEEDED | 400 | Bank account needed | Pick the bank account this statement is for before it is kept. | Choose the account from the list and send the statement again. | action:fix-field ~ Pick the bank account | books | 2026-11-17 |
| ACCOUNT_NOT_THIS_BOOK | 422 | Statement is for another account | This statement is for a different bank account than this book holds. Nothing was kept. | Check you opened the right client, then add the statement from this client's own bank. | action:open-blocker ~ Open the right client | books | 2026-12-17 |
| ACCOUNT_SWITCHED_OFF | 403 | Account switched off | This account is switched off, so you cannot sign in. Ask the owner of the business to switch it back on. | Ask the owner to switch the account back on. | - | people | 2026-11-19 |
| ACTION_ACCESS_ENDED | 409 | Access ended | The access this was prepared under has ended. You can return it. | Return it. | - | network | 2026-11-14 |
| ACTION_ALERT_NOT_RECORDED | 503 | Could not tell the owner | We could not record this for the owner, so nothing was posted. | Try again. | none ~ Tell support the code | network | 2026-11-15 |
| ACTION_BODY_CHANGED | 409 | Not the entry you were shown | This is not the entry you were shown. Open it again. | Open the action again. | - | network | 2026-11-14 |
| ACTION_BODY_INVALID | 422 | Action incomplete | The action is missing something it needs. | Fill in what the message names. | action:fix-field ~ Fill in what the message names | network | 2026-11-14 |
| ACTION_CLOSED | 409 | Action already moved on | This action has already moved on. Open the queue again. | Open the queue again. | action:open-blocker ~ Open the queue again | network | 2026-11-14 |
| ACTION_DUPLICATE | 409 | Already posted | This was already posted. Nothing was posted again. | Check the day book. | action:open-blocker ~ Check the day book | network | 2026-11-14 |
| ACTION_FIRM_ONLY | 403 | Adviser firm only | Only the adviser firm prepares and reviews. The owner accepts. | Sign in as the adviser firm. | - | network | 2026-11-14 |
| ACTION_KIND_INVALID | 422 | Action not accepted | Say what is to be done: a journal, a reversal, a lock, an unlock or a year close. | Pick one of the five. | action:fix-field ~ Pick one of the five | network | 2026-11-14 |
| ACTION_KIND_NOT_FOR_AUDITOR | 422 | Action not accepted | An auditor proposes an adjusting journal. Everything else is the firm's or the owner's. | Propose a journal; the owner decides. | action:fix-field ~ Propose a journal instead | accounting | 2026-12-02 |
| ACTION_NOT_ALLOWED | 403 | Access ended | This access has ended, so nothing was recorded. | Ask the owner of the books. | action:ask-owner:owner ~ Ask the owner for access | network | 2026-11-14 |
| ACTION_NOT_FOR_YOU | 403 | Not for you | Only the owner and the adviser firm work on these actions. | Sign in as the owner or the firm. | - | network | 2026-11-14 |
| ACTION_OWNER_ACCEPTS | 403 | The owner approves | This client's owner approves. The access does not let the firm post it. | Ask the owner to approve it. | action:ask-owner:owner ~ Ask the owner to approve | network | 2026-12-28 |
| ACTION_PARTY_NOT_IN_V1 | 422 | Not for an adviser | An adviser journal cannot name a customer, a supplier or a bill. The owner enters those. | Ask the owner to enter it. | action:ask-owner:owner ~ Ask the owner for access | network | 2026-11-14 |
| ACTION_QUEUE_FULL | 429 | Too many waiting | Too many bank lines are waiting for the owner. Send the rest after the owner clears some. | Ask the owner to clear the waiting lines. | action:ask-owner:owner ~ Ask the owner for access | network | 2026-11-28 |
| ACTION_REASON_NEEDED | 422 | Reason needed | Say why in 3 to 300 characters. | Write the reason. | - | network | 2026-11-14 |
| ACTION_REF_NEEDED | 422 | Reference needed | Add a reference. Without one, pressing Prepare twice makes two. | Add a reference. | action:fix-field ~ Add a reference | network | 2026-11-14 |
| ACTION_REF_OPEN | 409 | Already waiting | An action with this reference is already waiting. Open it from the queue. | Open the waiting action. | action:open-blocker ~ Open the waiting action | network | 2026-11-14 |
| ACTION_REF_POSTED | 409 | Already posted | This reference already holds an entry. It is not prepared again. | Check the day book. | action:open-blocker ~ Check the day book | network | 2026-11-14 |
| ACTION_REVERSE_MANUAL_ONLY | 422 | Not for an adviser | An adviser reverses journal entries only. A sale, a receipt or a bill is reversed by the owner. | Ask the owner to reverse it. | action:ask-owner:owner ~ Ask the owner for access | network | 2026-11-14 |
| ACTION_REVIEWER_NOT_NAMED | 403 | A named person must review | A review needs a named person of the firm, not the firm's own sign-in. | Sign in as yourself. | - | network | 2026-11-14 |
| ACTION_SELF_REVIEW | 403 | A colleague must review | You prepared this, so a colleague has to review it. | Ask a colleague to review it. | - | network | 2026-11-14 |
| ACTION_TOTAL_NEEDED | 422 | Total needed | Confirm the total and its currency as shown on the screen. | Confirm the total shown. | - | network | 2026-11-14 |
| ACTOR_KEY_TAKEN | 400/409 | Login key taken | That login key is already taken, even by someone who was removed. | Pick a different key. | - | actors | 2026-10-23 |
| ACTOR_NOT_FOUND | 404 | Person not found | That person is not on your team. | Pick someone from your team list. | - | chits | 2026-11-18 |
| ADDRESS_NOT_READABLE | 400 | Address not readable | A part of the address cannot be read. Nothing was done. | Open the page again from the menu, not from a link that was edited by hand. | - | server | 2026-11-18 |
| ADMIN_DISABLED | 503 | Platform approval is off | Platform approval is not switched on here. | Ask the platform operator to set the admin key. | - | channels | 2026-10-23 |
| ADMIN_KEY_WRONG | 403 | Platform key not accepted | That platform key is not accepted. | Check the key and try again. | - | channels | 2026-10-23 |
| ADVICE_EXISTS | 409 | Advice already recorded | An advice is already recorded for this payment. | Open the payment to see it. | action:open-blocker ~ Open the payment to see it | books | 2026-10-22 |
| AI_GATED | 402 | AI not available | AI drafting is not available for your shop right now. | Check your AI allowance in Settings. | - | governance | 2026-10-23 |
| AI_LIMIT | 429 | AI limit reached | You have used your AI allowance for now. | Try again later. | - | governance | 2026-10-23 |
| AI_NOT_CONNECTED | 503 | AI not set up | AI is not set up here, so nothing was drafted or saved. | Fill it in by hand, or ask support to set up AI. | none ~ Tell support the code | governance | 2026-11-20 |
| AI_PROVIDER | 502 | AI did not answer | The AI did not answer just now. | Try again in a moment. | - | governance | 2026-10-23 |
| AI_UNAVAILABLE | 503 | AI not connected | The AI is not available just now. | Try again later, or raise the request by hand. | - | capture | 2026-10-23 |
| ALL_REFUSED | varies | All refused | Every send was refused, so nothing went out. | Open Offers sent to see why. | - | marketing-results | 2026-10-22 |
| ALL_SENT | varies | All sent | Not an error. Everything on this counter has been sent. | Nothing to do. | - | verdict | 2026-10-22 |
| ALREADY_ASSIGNED | 409 | Already assigned | Someone just took this. | Pick another one, or ask them to hand it back. | - | actors | 2026-10-23 |
| ALREADY_CLAIMED | 409 | Already claimed | This business has already been claimed. | Sign in with its claim code, or ask the network for a new one. | - | network | 2026-10-23 |
| ALREADY_IN_BOX | 409 | Statement already kept | This statement file is already kept for this account. | Open the kept statement instead of adding it again. | action:open-blocker ~ Open the kept statement | books | 2026-11-17 |
| BATCH_ALREADY_RUNNING | 409 | Batch not finished | This statement has a batch that is not finished. | Open Batch upload and let it finish. | link:/accounts.html#bankbatch ~ Open Batch upload | books | 2026-12-30 |
| BATCH_CANNOT_STOP | 409 | Cannot stop this upload | This upload was not stopped. | Reload the list to see where the upload stands. | action:refresh ~ Reload the list | books | 2026-12-30 |
| ALREADY_PAID | 409 | Already paid | This looks like a payment you already recorded. | Check the list, then confirm if it is really a new one. | action:open-blocker ~ Check the list of payments | books | 2026-10-22 |
| ALREADY_RECORDED | 409 | Already recorded | That is already recorded. | Refresh the list: it is already there. | action:refresh ~ Reload the list | books | 2026-10-23 |
| ALREADY_REVERSED | 409 | Already reversed | This entry was already reversed. | Open the reversal to see it. | action:open-blocker ~ Open the reversal to see it | books | 2026-10-22 |
| AMBIGUOUS_NAME | 409 | Ambiguous name | More than one business has that name. | Ask your admin for the exact login. | - | signin | 2026-10-22 |
| AMEND_LINE_INDEX | 400 | Bad line number | The correction does not say which line it corrects. | Send the line number (line_index) or the line id. | - | chits | 2026-10-25 |
| AMEND_LINE_NEEDS_ITEM | 400 | Replacement line has no item | A replacement line needs an item. Name the item, or remove the line. | Name the item on the line, or remove the line. | - | chits | 2026-10-25 |
| AMEND_NOTHING | 400 | Nothing to amend | The correction names no line. | Send at least one line to correct. | - | chits | 2026-10-25 |
| AMEND_NOT_A_NUMBER | 400 | Quantity or price not a number | A quantity or a price on the correction is not a number. | Type a plain number and try again. | - | chits | 2026-10-25 |
| AMEND_REASON_TOO_LONG | 400 | Reason too long | The reason for the correction is too long to keep whole, so nothing was saved. | Shorten the reason to 500 characters or fewer and save again. | - | chits | 2026-12-25 |
| AMOUNT_IN_MINOR | 400 | Send the amount in the smallest unit | The amount was not sent in the form the books read, so nothing was saved. | Use amount_minor; a decimal amount is not read. | - | chits | 2026-11-21 |
| ANSWERED | 409 | Already answered | Not found, or already answered: an answer is given once. | Refresh the list. | - | crm | 2026-10-23 |
| ASK_COOLING_OFF | 429 | Refused a short while ago | That business refused your request a short while ago. | Try again a little later. | - | network | 2026-11-28 |
| ASK_LIMIT | 429 | Too many requests to connect | You or that business have had a lot of requests to connect lately. | Wait for answers, or try again later. | - | network | 2026-11-28 |
| ASSIGNEE_VIEW_ONLY | 400 | Cannot take a follow-up | That person has view-only access, so they cannot take a follow-up. | Pick someone who can edit. | action:fix-field ~ Pick someone who can edit | crm | 2026-11-18 |
| ASSIGN_AT_CAPACITY | 409 | Retired: not raised | Retired: giving work by hand is no longer refused at the task limit. | Nothing to do: the answer says who went over the limit. | - | actors | 2026-11-17 |
| ASSIGN_HELD_BY_OTHER | 403 | Held by someone else | Someone else already holds one of these clients. Only the partner or a manager can move it. | Ask the partner or a manager. | - | actors | 2026-11-19 |
| ASSIGN_PICKUP_OFF | 403 | Picking up is off | Your practice has turned off picking up clients. | Ask the partner or a manager to assign. | - | actors | 2026-11-19 |
| ASSIST_BAD_REQUEST | 422 | Question not usable | That question could not be used. | Read the sentence shown, fix it and try again. | - | assist | 2026-10-23 |
| ASSIST_GATED | 503 | Assistant resting | The assistant is resting for now. | The help library answers instead; try again later. | - | assist | 2026-10-22 |
| ASSIST_NOT_CONFIGURED | 503 | Assistant not switched on | The assistant is not switched on here yet. | The help library answers instead. | - | assist | 2026-10-23 |
| ASSIST_NOT_HELPDESK | 403 | Help desks only | Only a help desk can publish to its catalogue. | Ask your help desk to publish this answer. | - | assist | 2026-10-23 |
| ASSIST_NOT_OWNER | 403 | Owned by another brand | That belongs to another brand, so you cannot change it. | Change only what your own business owns. | - | assist | 2026-10-23 |
| ASSIST_NO_ANSWER | 502 | No answer this time | The assistant did not produce an answer. | Try again, or read the help library. | - | assist | 2026-10-23 |
| ASSIST_REVIEW_RETIRED | 410 | Review has moved | Reviewing questions here is retired. | Answer the question on its chit, then publish it. | - | assist | 2026-10-23 |
| ASSIST_SIGN_IN | 503 | Sign in for the assistant | Sign in for fuller answers from the assistant. | Sign in and ask again; the help library answers meanwhile. | - | assist | 2026-10-22 |
| ASSIST_UPSTREAM | 502 | Assistant busy | The assistant is busy right now. | Try again in a moment. | - | assist | 2026-10-23 |
| ATTACHMENT_ADD_ONLY | 409 | Receipt is kept | A receipt on a posted entry is never deleted or replaced. | Attach the right receipt beside it. | action:open-blocker ~ Open the entry | attachments | 2026-11-20 |
| ATTACHMENT_EMPTY | 400 | File is empty | That file has nothing in it. | Choose a file that is not empty. | action:fix-field ~ Choose a file with something in it | attachments | 2026-10-23 |
| ATTACHMENT_ENTRY_FIELDS_MISSING | 400 | Receipt details missing | The entry, the file's name or the file itself was left out. | Open the entry from the Day book, choose the file again, then send. | action:fix-field ~ Choose the file again | attachments | 2026-11-27 |
| ATTACHMENT_ENTRY_NOT_FOUND | 404 | No such entry | There is no such entry in these books. | Open the entry from the Day book and try again. | action:refresh ~ Open the Day book again | attachments | 2026-11-20 |
| ATTACHMENT_ENTRY_NOT_READY | 503 | Receipts not switched on | Receipts on entries are not switched on yet. Nothing was attached. | Try again after the update has been applied. | none ~ Tell support the code | attachments | 2026-11-20 |
| ATTACHMENT_FIELDS_MISSING | 400 | File details missing | The chit, the file's name or the file itself was left out. | Choose the chit and the file again, then send. | action:fix-field ~ Choose the chit and file again | attachments | 2026-10-23 |
| ATTACHMENT_NOT_A_PARTICIPANT | 403 | Not on this chit | You are not on this chit, so you cannot put a file on it. | Open a chit you are part of and try again. | none ~ Nothing to press here | attachments | 2026-10-23 |
| ATTACHMENT_NOT_ENTRY_SEAT | 403 | Cannot attach a receipt | Only the owner or someone who can edit may attach a receipt to an entry. | Ask the owner, or leave a Query on the entry. | action:ask-owner:owner ~ Ask the owner for access | attachments | 2026-11-20 |
| ATTACHMENT_TYPE_NOT_ALLOWED | 415 | File type not accepted | Only a JPEG, PNG or PDF can be attached. | Save the photo as JPEG or PNG, or use a PDF, and try again. | action:fix-field ~ Use a JPEG, PNG or PDF | attachments | 2026-11-20 |
| AUTO_TOKEN | varies | Auto token | This sign-in is no longer valid. | Sign in again. | - | auth | 2026-10-22 |
| A_INVARIANT | 422 | Rule would be loosened | That would loosen a rule the platform has set. | Only tighten the setting, never loosen it. | - | governance | 2026-10-23 |
| BAD_AFTER | 400 | Bad day word | Pick one of the days offered. | Choose a day from the list. | action:fix-field ~ Choose a day from the list | crm | 2026-10-23 |
| BAD_ASSIGNEE | 400 | Not on your team | That person is not on your team. | Pick someone from your team. | action:fix-field ~ Pick someone from your team | crm | 2026-10-23 |
| BAD_BEFORE | 400 | Bad time | Give the time as a date. | Pick a date and try again. | action:fix-field ~ Pick a date and try again | crm | 2026-10-23 |
| BAD_BOUND | 400 | A line is too large | A line has a quantity, a price or a total above the most a line can hold. | Check the quantity and the price; send smaller figures. | - | tax | 2026-11-13 |
| BAD_CHANNEL | 400 | Bad channel | Pick phone, SMS, WhatsApp, email or ChitBridge. | Pick one of those. | action:fix-field ~ Pick one of those | crm | 2026-10-23 |
| BAD_DUE | 400 | Bad due day | Pick a day from today. | Choose today or a later day. | action:fix-field ~ Choose today or a later day | crm | 2026-10-23 |
| BAD_FLAG | 400 | Flag not true or false | Answer yes or no. | Pick yes or no. | action:fix-field ~ Pick yes or no | api | 2026-10-23 |
| BAD_FORM | 400 | Return form not offered | That return is not one we build. Ask for GSTR-1 or GSTR-3B. | Pick GSTR-1 or GSTR-3B and try again. | - | tax | 2026-11-09 |
| BAD_GROUP | 400 | Not a stage | That is not one of the stages. | Pick a stage from the list. | action:fix-field ~ Pick a stage from the list | crm | 2026-10-23 |
| BAD_ID | 400 | Not a valid id | That link is not valid. | Open it again from the list. | action:fix-field ~ Open it again from the list | crm | 2026-10-23 |
| BAD_KEY | 400 | Not a segment | That is not a segment or a group. | Pick one from the list. | action:fix-field ~ Pick one from the list | crm | 2026-10-23 |
| BAD_KIND | 400 | Unknown grouping | That grouping is not known. | Use the buttons on the screen. | action:fix-field ~ Use the buttons on the screen | crm | 2026-10-23 |
| BAD_LINE | 400 | A line is not a line | A line in the list is not an object (it is empty, a number or text). | Send each line as an object with a name, a quantity and a price. | - | tax | 2026-11-13 |
| BAD_LINE_ID | 400 | Invalid line id | A line's own id is not an id, or two lines share one, so nothing was saved. | Leave line_id out and one is made, or send the one the chit gave. | - | chits | 2026-11-12 |
| BAD_NAME | 400 | Bad name | Name it in up to 40 letters, digits, spaces, - & /. | Check the name and try again. | action:fix-field ~ Check the name and try again | crm | 2026-10-23 |
| BAD_NEXT | 400 | Page not allowed | That page cannot be opened after signing in. | Start again from the sign-in page. | - | auth | 2026-11-17 |
| BAD_OUTCOME | 400 | Bad outcome | Pick what happened on the call. | Tap one of the outcome buttons. | action:fix-field ~ Tap an outcome button | crm | 2026-10-23 |
| BAD_PERIOD | 400 | Bad period | Ask for a week, a month, a quarter or a year. | Pick one of those and try again. | - | till-summary | 2026-10-22 |
| BAD_PHONE | 400 | Bad phone | Type the mobile number with its country code, 10 to 15 digits. | Check the number and try again. | action:fix-field ~ Check the number and try again | counters | 2026-10-22 |
| BAD_PRICE | 400 | Price below zero or not a number | A price or discount on this line cannot be used. Check it is 0 or more. | Send a price of 0 or more, as a number, and a discount no larger than the line. | - | tax | 2026-10-23 |
| BAD_PURPOSE | 400 | Bad purpose | Pick service or marketing. | Pick one of those. | action:fix-field ~ Pick one of those | crm | 2026-10-23 |
| BAD_QTY | 400 | Quantity not above zero or not a number | A line, on a quote, on a chit being sent, on the pricing service or on the offers service, needs a quantity above 0, as a number. | Send a quantity above 0 on every line, as a number. | - | tax | 2026-10-23 |
| BAD_RATE | 400 | Tax rate out of range or not a number | A tax rate on this line is not between 0 and 100. Check the rate. | Send a rate from 0 to 100 (cess 0 or more), as a number. | - | tax | 2026-10-23 |
| BAD_STATE | 409 | Not in that state | This connection is not in a state where that can be done. | Refresh the list and look at where it stands. | - | network | 2026-10-23 |
| BAD_TYPE | 400 | Unknown connection type | A connection is either governance or commercial. | Send one of those two words. | - | network | 2026-10-23 |
| BANK_ACCOUNT_CHECK_UNAVAILABLE | 503 | Bank account check unavailable | We could not check this statement against the book's bank account. Nothing was saved. Try again shortly. | Try again in a moment. | none ~ Try again | books | 2026-12-17 |
| BANK_ACCOUNT_FULL | 409 | Account is full | This account holds as many details as it can. Nothing was saved. | Keep the details on another account. | none ~ Keep fewer details | settings | 2026-12-31 |
| BANK_ACCOUNT_GONE | 404 | Bank account not found | That bank account is not here. Nothing was changed. | Open the page again. | action:refresh ~ Reload the list | settings | 2026-12-31 |
| BANK_ACCOUNT_INVALID | 422 | Bank account not usable | The account this payment names is not an active cash or bank account of this business, or it is kept in another currency, so nothing was saved. | Pick the bank or cash account the money went through, then add it again. | action:fix-field ~ Pick the bank account | finance | 2026-12-22 |
| BANK_ACCOUNT_NOT_READY | 422 | Bank account not stored yet | This payment names the bank account it belongs to, and the database update that stores it has not been run yet. Nothing was saved. | Ask the owner of the service to run the update, then add it again. | none ~ Tell support the code | finance | 2026-12-22 |
| BANK_ACCOUNT_RETIRED | 409 | Bank account retired | This bank account is retired, so nothing was kept. | Bring it back first. | none ~ Bring the account back | settings | 2026-12-31 |
| BANK_ACCOUNT_TWICE | 409 | Number already kept | This number is already kept as another account. Nothing was saved. | Change that account instead. | action:refresh ~ Reload the list | settings | 2026-12-31 |
| BANK_ACCOUNT_USED | 409 | Bank account in use | This account has been used, so it was not deleted. | Retire it instead. | none ~ Retire the account | settings | 2026-12-31 |
| BANK_DETAILS_UNREADABLE | 503 | Bank details unreadable | The saved bank details could not be read. Nothing was changed. Try again shortly. | Try again shortly. | none ~ Try again shortly | settings | 2026-12-31 |
| BANK_EDIT_ON_SETTINGS | 409 | Change on Bank settings | Bank accounts are changed on the Bank settings page, so nothing was saved. | Open the Bank settings page. | none ~ Use Bank settings | settings | 2026-12-31 |
| BANK_FIELD_BAD | 422 | Bank detail not right | A bank detail does not read as it should, so nothing was saved. | Check the detail named and save again. | none ~ Correct the detail | settings | 2026-12-31 |
| BANK_HAS_BALANCE | 409 | Account has a balance | This account still has a balance, so it was not retired. | Move the balance to another account first. | none ~ Move the balance first | settings | 2026-12-31 |
| BANK_LAST4_NOT_READY | 503 | Update pending | The last four digits were not saved. They can be kept after the next update. | Try again after the next update. | none ~ Try after the next update | books | 2026-12-27 |
| BANK_LEDGER_BAD | 422 | Not a bank account | The account picked is not a bank account in Accounts. Nothing was saved. | Pick a bank account. | none ~ Pick a bank account | settings | 2026-12-31 |
| BANK_LEDGER_TAKEN | 409 | Account already linked | That account in Accounts is used by another bank account. Nothing was saved. | Pick another, or make a new one. | none ~ Pick another account | settings | 2026-12-31 |
| BANK_LINE_ACCOUNT_WRONG | 422 | Not this account | The account named for this bank line is not one side of this move. Nothing was posted. | Record the line from its own account's statement. | action:fix-field ~ Choose the account of this statement | books | 2026-12-27 |
| BANK_MAIN_STAYS | 409 | Main bank account stays | This is the main bank account, so it was not retired or deleted. | If your bank changed, change its number. | none ~ Change its number | settings | 2026-12-31 |
| BANK_NO_MAIN | 409 | No main bank account | Accounts has no main bank account yet. Nothing was saved. | Set up the main bank account in Accounts. | none ~ Set up Accounts first | settings | 2026-12-31 |
| BANK_REF_NEEDED | 422 | Request has no id | The request has no id of its own, so nothing was saved. | Open the page again. | action:refresh ~ Reload the page | settings | 2026-12-31 |
| BY_NEEDED | 422 | Say how long each period is | Pick months, quarters, half years or years to go with the number of periods. | Send by with count. | action:fix-field ~ Pick the kind of period | books | 2026-12-27 |
| BY_OR_DATES | 422 | Periods or dates, not both | Pick either a number of periods and the last one, or your own dates, not both. | Send count and by, or the dates, not both. | action:fix-field ~ Keep one of the two | books | 2026-12-27 |
| COUNT_INVALID | 400 | Line count not usable | The number of lines still to answer must be a whole number from 0 to 100000, so nothing was saved. | Check the count and send it again. | none ~ Tell support the code | finance | 2026-12-22 |
| DELIVERY_ALREADY_BILLED | 200 | Already counted | Some of these were already counted from their bill, so they are not counted twice. | Nothing to do; the line leaves the queue. | - | rail | 2026-12-26 |
| DELIVERY_BILL_OTHER_ORDER | 200 | Bill of another order | That bill is for another order, so nothing is marked delivered here. | Nothing to do; the line leaves the queue. | - | rail | 2026-12-26 |
| DELIVERY_BILL_WITHDRAWN | 200 | Bill withdrawn | The bill was withdrawn, so nothing is marked delivered for it. | Nothing to do; the line leaves the queue. | - | rail | 2026-12-26 |
| DELIVERY_ORDER_CANCELLED | 200 | Order closed | The order was cancelled or turned down, so nothing more is marked delivered. | Nothing to do; the line leaves the queue. | - | rail | 2026-12-26 |
| LAST4_INVALID | 400 | Four digits only | Give the last four digits of the account number, never the whole number. | Type the four digits at the end of the account number. | action:fix-field ~ Type the last four digits | books | 2026-12-27 |
| STATEMENT_NOT_READY | 503 | Statement count not stored yet | The database update that keeps the count of lines to answer has not been run yet. Nothing was saved. | Ask the owner of the service to run the update, then try again. | none ~ Tell support the code | finance | 2026-12-22 |
| BANK_ACCOUNT_NO_ROLE | varies | Account has no bank role | This line sits on an account that is not a cash, bank, UPI or card account, so it was not kept. Nothing was saved. | Pick a cash, bank, UPI or card account for the statement, then add it again. | action:fix-field ~ Pick the bank account | finance | 2026-12-20 |
| BANK_FIGURES_DONT_ADD | 409 | Bank figures do not add up | The figures on this statement do not add up, so nothing was saved. | Work the statement again from the Bank page, then sign off. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-11-22 |
| BANK_LINES_UNMATCHED | 409 | Statement lines still unmatched | Some bank lines are not matched or explained, so the month was not signed off. | Match, add or explain each line under Needs you on the Bank page, then sign off. | action:fix-field ~ Settle the lines under Needs you | finance | 2026-11-28 |
| BANK_LINE_TAKEN | 409 | Bank line already used | This bank line is already used, so a second sale was not made. | Open the first entry or sale. | action:open-blocker ~ Open the first entry or sale | chits | 2026-12-05 |
| BANK_MONEY_STANDS | 409 | Already in your books? | This money looks already in your books, so nothing was added. | Open the entry named; say whether it is the same money or other money. | none ~ Open the entry named | books | 2026-12-30 |
| BANK_MONTH_CLOSED_TO_MOVES | 422 | Bank month signed off | That month is signed off at the bank. Re-open the sign-off first; nothing was posted. | Re-open the sign-off from the Bank page, then accept again. | link:/accounts.html#bank ~ Open the Bank page | books | 2026-12-28 |
| BANK_MONTH_SIGNED | 200 | Bank month already signed off | This entry falls inside a month already signed off at the bank, so that sign-off will show as out of date. | Pick a date after the sign-off, or save and reconcile the bank again. | action:fix-field ~ Pick a later date | finance | 2026-11-29 |
| BANK_RULE_AGAINST_ANOTHER | 422 | Rule goes against another | This rule goes against another rule: both take the same lines, with different answers. Nothing was kept. | Change one of them, or say that this one comes first. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-30 |
| BANK_RULE_HAS_POSTED | 422 | Rule has posted entries | This rule has posted entries, so it was not deleted. | Switch it off instead. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-30 |
| BANK_RULE_THERE_ALREADY | 422 | Rule is there already | This rule is there already, so no second rule was made. | Change the rule that is there. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-30 |
| BANK_SIGNOFF_ALREADY_REOPENED | 409 | Sign-off already re-opened | This sign-off was already re-opened. | Sign the month off again from the Bank page. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-11-29 |
| BANK_SIGNOFF_CLOSING_DIFFERS | 409 | Closing differs from the kept statement file | The statement file you kept closes at a different amount than the one you are signing, so it was not saved. | Check the closing balance on the statement, then sign off. | action:fix-field ~ Check the closing balance | finance | 2026-12-02 |
| BANK_SIGNOFF_DIFFERENCE | 409 | Bank and books differ | The bank and your books differ, so the month was not signed off and nothing was saved. | Explain the lines under Needs you on the Bank page until the difference is nil, then sign off. | action:fix-field ~ Explain the lines that differ | finance | 2026-11-29 |
| BANK_SIGNOFF_NET_UNPROVEN | 409 | The listed items are not proven | The items listed are not all in your books, or do not add up to the amount sent, so nothing was signed off or saved. | Update this page if it asks you to, then match or add the lines under Needs you on the Bank page and sign off again. | action:fix-field ~ Check the items you listed | finance | 2026-12-14 |
| BANK_SIGNOFF_NOT_LATEST | 409 | A later month is still signed | A later month is still signed off, so this one was not re-opened. | Re-open the latest signed month first, then this one. | action:open-blocker ~ Re-open the latest signed month | finance | 2026-11-29 |
| BANK_SIGNOFF_PAST_STATEMENT | 409 | Sign-off runs past the statement | This sign-off runs to a day after the statement itself ends, so it was not saved. | Sign off only as far as the statement goes, or load the rest of the statement first. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-11-28 |
| BANK_SIGNOFF_SUSPENSE | 409 | Lines parked in Suspense | Some lines of this month are parked in Suspense, so the month was not signed off. | Say what each parked line is under Needs you on the Bank page, then sign off. | action:fix-field ~ Settle the parked lines | finance | 2026-12-17 |
| BANK_TRANSFER_STANDS | 409 | Already in your books? | This move looks already in your books, so nothing was added. | Open the entry named; say whether it is the same move or another. | none ~ Open the entry named | books | 2026-12-27 |
| BEFORE_BOOKS_START | 422 | Before your books start | This period is before the day your books start, so there is nothing here to close. | If you lodged it outside ChitBridge, leave it. To have its figures here, bring them in as opening balances. | link:/accounts.html#opening ~ Open the opening balances | accounting | 2026-12-02 |
| BILL_NOT_RECORDED | varies | Bill not recorded | That bill has not reached ChitBridge yet. | It is tried again once the bill arrives. | none ~ Record the bill first | till | 2026-10-22 |
| BILL_NO_BAD | 422 | Bill number refused | The bill number is empty, too long or has a character the country does not allow, so the bill was not taken. | Number the bill again within the limit and send it. | - | chits | 2026-11-21 |
| BILL_NUMBER_TAKEN | 409 | Bill number already used | That bill number is already on another bill of this shop, so this bill was not taken. | Number the bill again and send it. | - | chits | 2026-11-21 |
| BILL_WITHDRAWN | 409 | Bill already withdrawn | That bill was cancelled or rejected, so a credit note cannot be raised against it. | It was already reversed whole. Nothing more to do. | - | chits | 2026-11-13 |
| BODY_TOO_LARGE | 413 | Too large | What you sent is too big to accept. | Send less at a time. | action:fix-field ~ Send less at a time | api | 2026-10-22 |
| BOOKS_ACTION_NOT_SWITCHED_ON | 503 | Not switched on yet | Adviser actions are not switched on yet. | Try again later. | none ~ Tell support the code | network | 2026-11-14 |
| BOOKS_DRAFTS_NOT_SWITCHED_ON | 503 | Not switched on yet | Journal drafts are not switched on yet. Nothing was saved. | Try again later. | none ~ Tell support the code | network | 2026-12-27 |
| DRAFT_CHANGED | 409 | Changed by someone else | Somebody else saved this draft since you opened it. Open it again. Nothing was saved. | Open the draft again. | none ~ Open it again | network | 2026-12-27 |
| BOOKS_BAD_REQUEST | 400 | Ledger needs an answer | The ledger needs one more answer before it can do that. | Read the question shown and answer it. | action:fix-field ~ Answer the question shown | books | 2026-10-22 |
| BOOKS_BASELINE_NOT_MIGRATED | 503 | Marking not switched on | Marking a client as checked is not switched on yet. The count still works. | Try again after the update. | none ~ Tell support the code | network | 2026-11-17 |
| BOOKS_BASELINE_SEEN_TO | 400 | Check point not valid | That check point is not valid. | Open the changed entries again, then press Mark as checked. | action:refresh ~ Open the changed entries again | network | 2026-11-17 |
| BOOKS_BATCH_HELD | 409 | Batch not taken | The owner approves entries here, so send them one at a time. | Send the entries one at a time. | action:fix-field ~ Send the entries one at a time | accounting | 2026-11-22 |
| BOOKS_CLOSE_ORDER | 409 | Earlier periods first | Earlier tax periods are still open; they close first, oldest first. | Check the list, then confirm to close them all. | action:retry ~ Confirm and close | books | 2026-12-15 |
| BOOKS_CLOSE_CHANGED | 409 | Figures changed | The figures changed since you looked, so nothing was closed. | Check the new figures, then confirm again. | action:retry ~ Confirm again | books | 2026-12-15 |
| BOOKS_CONFLICT | 409 | Ledger cannot take that | The ledger cannot take that as it stands. | Read the sentence shown, fix it and try again. | action:fix-field ~ Fix what the sentence says | books | 2026-10-23 |
| BOOKS_CONSTITUTED | 422 | Chart already in use | This ledger already has entries, so its accounts cannot be set up again. | Add or change accounts one by one instead. | action:fix-field ~ Add or change accounts one by one | books | 2026-11-17 |
| BOOKS_ENGINE | 503 | Ledger calculations unavailable | The ledger calculations are not available yet. | Try again later. If it stays, tell us. | none ~ Tell support the code | books | 2026-10-23 |
| BOOKS_FIGURE_DIFFERS | 409 | Books figure differs | The books show a different amount on that day than the statement, so nothing was saved. | Open the Bank page again so the figures are read from the books, then sign off. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-11-21 |
| BOOKS_FOR_NOT_HERE | 403 | Not a books request | Client books open only from the books screens. Nothing was done. | Open the client's books from the books screens. | link:/accounts.html ~ Open the books screens | network | 2026-11-15 |
| BOOKS_FOR_READ_ONLY | 403 | Read only for a firm seat | You can read this, not change it. Nothing was done. | Ask the firm or the owner to make the change. | action:ask-owner:firm ~ Ask the firm for access | network | 2026-11-19 |
| BOOKS_GRANT_CAP_INVALID | 422 | Limit not accepted | Give the limit and its currency together, as a positive amount. | Fill in both, or leave both empty. | action:fix-field ~ Fill in both, or leave both empty | network | 2026-11-15 |
| BOOKS_GRANT_CONSENT_NEEDED | 422 | Say yes to the consent | Read what your auditor can see, then say yes. | Tick the yes under the plain words and send again. | action:fix-field ~ Tick the yes and send again | network | 2026-11-14 |
| BOOKS_GRANT_ENDED | 403 | Access has ended | This access was ended, or has run out. Ask the owner of the books to renew it. | The owner can give access again from the access screen. | action:ask-owner:owner ~ Ask the owner for access | network | 2026-11-14 |
| BOOKS_GRANT_EXISTS | 409 | Access already given | This business can already read your books. Change the end date instead. | Open the access and edit its end date. | action:open-blocker ~ Open the access | network | 2026-11-14 |
| BOOKS_GRANT_EXPIRY_INVALID | 422 | End date not allowed | Pick an end date in the future, no more than 36 months away. | Choose a date between tomorrow and 36 months from today. | action:fix-field ~ Choose an end date within 36 months | network | 2026-11-14 |
| BOOKS_GRANT_LOG_UNAVAILABLE | 503 | Could not record the look | We could not record this look at the books, so nothing was shown. | Try again in a minute. | none ~ Tell support the code | network | 2026-11-14 |
| BOOKS_GRANT_NONE | 403 | No access given | No access has been given for these books. | Ask the owner of the books to give access. | action:ask-owner:owner ~ Ask the owner for access | network | 2026-11-14 |
| BOOKS_GRANT_NOT_ASSIGNED | 403 | Client not assigned to you | This client is not assigned to you. Ask the partner to assign it. | Ask the partner to assign this client to you. | action:ask-owner:partner ~ Ask the partner for access | network | 2026-11-17 |
| BOOKS_GRANT_NOT_FOR_YOU | 403 | Not for this login | Only an owner, or a person with the auditor role, can open another business's books. | Sign in as the owner or as an auditor. | action:signin ~ Sign in as the owner or auditor | network | 2026-11-14 |
| BOOKS_GRANT_NOT_LIVE | 403 | Connection is off | You are no longer connected to this business, so its books are closed to you. | Reconnect with the business, then try again. | action:ask-owner:owner ~ Ask the business to reconnect | network | 2026-11-14 |
| BOOKS_GRANT_NOT_RECORDED | 503 | Change not recorded | We could not record this change, so nothing was changed. | Try again. | none ~ Tell support the code | network | 2026-11-14 |
| BOOKS_GRANT_NOT_SWITCHED_ON | 503 | Not switched on yet | Access for your auditor is not switched on yet. | Try again later. | none ~ Tell support the code | network | 2026-11-14 |
| BOOKS_GRANT_NO_PARENT | 422 | Not your network parent | Pick the business in your network that audits you. | Choose the business that sits above you in your network. | action:fix-field ~ Choose the business that audits you | network | 2026-11-14 |
| BOOKS_GRANT_POSTING_INVALID | 422 | Posting choice not accepted | Pick: your adviser posts for you, or you approve each post. | Pick one of the two. | action:fix-field ~ Pick one of the two | network | 2026-11-15 |
| BOOKS_GRANT_POSTING_NEEDED | 422 | Say who posts | Say who posts: your adviser posts for you, or you approve each post. | Pick one of the two. | action:fix-field ~ Pick one of the two | network | 2026-11-15 |
| BOOKS_GRANT_PRESET_INVALID | 422 | Access kind not accepted | Pick auditor or adviser. | Choose auditor or adviser. | action:fix-field ~ Choose auditor or adviser | network | 2026-11-14 |
| BOOKS_GRANT_PURPOSE_INVALID | 422 | Purpose too short or long | Say why in 3 to 300 characters. | Write the reason in a few words. | action:fix-field ~ Write the reason in a few words | network | 2026-11-14 |
| BOOKS_GRANT_RATE | 429 | Too many requests | Too many requests for these books. Wait a minute. | Wait a minute, then try again. | action:retry-after ~ Try again in {n} s | network | 2026-11-14 |
| BOOKS_NOT_FOUND | 404 | Bank account not found | That bank account was not found in this shop's ledger. | Pick the bank account from the list and try again. | action:fix-field ~ Pick the bank account from the list | books | 2026-11-14 |
| BOOKS_NOT_MIGRATED | 503 | Ledger update pending | This entry was not recorded. Keep the paper record and enter it after the next update. | Try again after the next update. | none ~ Tell support the code | books | 2026-11-07 |
| BOOKS_NOT_ON | 422 | Ledger not switched on | The ledger is not switched on for this shop yet. | Switch the ledger on first, then try again. | action:ask-owner:owner ~ Ask the owner to switch it on | books | 2026-11-28 |
| BOOKS_OFF | 422 | Ledger is off | Switch the ledger on first. | Switch the ledger on in the books settings, then try again. | action:ask-owner:owner ~ Ask the owner to switch it on | books | 2026-11-21 |
| BOOKS_OWNER_APPROVES_OFF | 409 | Approval is not switched on | The owner has not asked to approve entries. Record it in the Day book and it posts. | Record the entry in the Day book, or ask the owner to switch approval on. | action:ask-owner:owner ~ Ask the owner for access | books-actions | 2026-11-20 |
| BOOKS_PACK_BACKWARD | 422 | Rules version not newer | This shop already reads the rules at that version or a newer one, so it cannot move back. | Pick a rules version newer than the one in use. | action:fix-field ~ Pick a newer rules version | books | 2026-11-28 |
| BOOKS_PACK_FROM | 422 | Start day not valid | The new rules can only start on the first day of a tax period. | Pick the first day of a tax period and try again. | action:fix-field ~ Pick the first day of a tax period | books | 2026-11-28 |
| BOOKS_PACK_NOT_MIGRATED | 422 | Rules history pending | Changing the rules version arrives after the next update. Nothing was changed. | Try again after the next update. | none ~ Try after the next update | books | 2026-11-28 |
| BOOKS_PACK_VERSION_MISMATCH | 422 | Closed under older rules | This period was closed under earlier rules. Its closed figures stay as they are. | No action needed; the closed figures are not recalculated. | none | books | 2026-11-28 |
| BOOKS_PACK_VERSION_UNKNOWN | 422 | Rules version not held | That rules version is not available, so nothing was read or changed. | Pick a rules version from the list, or ask support. | action:fix-field ~ Pick a rules version from the list | books | 2026-11-28 |
| BOOKS_PAYMENT_OVER | 422 | Payment above what is owed | That is more than this period owes. | Pay what is owed, or correct the amount. | action:fix-field ~ Correct the amount | books | 2026-12-15 |
| BOOKS_REFUSED | 422 | Ledger refused | The ledger refused that, and the sentence says why. | Fix what the sentence says and try again. | action:fix-field ~ Fix what the sentence says | books | 2026-10-23 |
| RECLASS_OFF | 422 | Not switched on | Moving a ledger to another group is not switched on yet. | Ask again when it is. | none ~ Ask your accountant to wait | books | 2026-12-16 |
| RECLASS_STATEMENT_CHANGE | 422 | Moves it between statements | That moves the ledger between the balance sheet and the profit and loss. | Say that is what you mean, or pick a group of the same kind. | action:fix-field ~ Confirm the change of statement | books | 2026-12-16 |
| BOOKS_RULE_MISSING | 422 | No rule for that day | No rule says what to do on that day, so nothing was done. | Ask support to add the rule for that date. | none ~ Tell support the code | books | 2026-12-15 |
| BOOKS_SIGNOFF_SELF_PREPARED | 403 | You prepared this | You prepared entries since your last check, so you cannot sign them off. Ask a colleague to check them. | Ask a colleague who did not prepare them to mark the client as checked. | action:ask-owner:firm ~ Ask a colleague to check them | network | 2026-11-19 |
| BOOKS_SINCE_FIRM_ONLY | 400 | Since my last check needs a client | 'Since my last check' is for a firm reading a client's books. Open a client first. | Open a client from your list first. | action:fix-field ~ Open a client from your list | network | 2026-11-17 |
| BOOKS_START_CHITS | 422 | Bills in those years | Moving your start back would post bills you already have a second time. | Move the older years in from the opening balances instead. | none ~ Use opening balances for older years | books | 2026-12-16 |
| BOOKS_START_CLOSED | 422 | A month is closed | A month or a return period is already closed, so the start cannot move back past it. | Open it again first, then move your earlier years in. | none ~ Those years stay closed | books | 2026-12-16 |
| BOOKS_START_ENTRIES | 422 | Entries in those years | Your books already hold entries in the years you want to move in. | Move in only the years your books do not hold. | none ~ Pick years your books do not hold | books | 2026-12-16 |
| BOOKS_START_NOT_MIGRATED | 422 | Start change pending | Moving the start back arrives after the next update. Nothing was changed. | Try again after the next update. | none ~ Try after the next update | books | 2026-12-16 |
| BOOKS_START_OPENING | 422 | Opening balance held | Your books already hold an opening balance. | Reverse the opening first, then move your earlier years in. | none ~ Reverse the opening first | books | 2026-12-16 |
| BOOKS_START_SIGNED | 422 | Bank statement signed off | A bank statement is already signed off before that day. | Move in only the years your books do not hold. | none ~ Pick years your books do not hold | books | 2026-12-16 |
| BOOKS_START_TOO_EARLY | 422 | Too many years back | Your books can start at most 3 financial years before the year you opened in. | Anything older goes in as an opening balance. | none ~ Put older amounts in the opening balance | books | 2026-12-16 |
| BOOKS_START_UNCONFIRMED | 422 | Confirm the new start | This moves your books' first day back and cannot be raised later. | Confirm it to go on. | none ~ Confirm to go on | books | 2026-12-16 |
| BOTH_ROLES_ONE_FIRM | varies | Both kinds of access | This business already holds the other kind of access to your books. It will both review your books and prepare entries in them. Make sure that is what you want. | Check who holds which access before you go on. | - | network | 2026-11-15 |
| BRIDGE_MISSING | 409 | The tax check figures are missing | This bill arrived without its tax check figures, so it was not saved. | Reload the counter and make the bill again; we have been told and no override exists. | - | chits | 2026-11-13 |
| BUSINESS_STATUS_UNREAD | 503 | Could not verify your session | Could not verify your session. This is our fault, not your login. | Try again in a moment. If it stays, tell us. | - | auth | 2026-11-21 |
| BUYER_TAX_ID_BAD | 400 | Buyer tax number not accepted | The buyer's tax number on this bill does not check out for your country. | Check the buyer's number and send the bill again. | - | chits | 2026-10-30 |
| B_CAPABILITY | 422 | More than the plan allows | That is more than this shop's plan allows. | Choose from what the plan grants. | - | governance | 2026-10-23 |
| CAPABILITY_OFF | 403 | Capability off | This shop has switched its connector capability off, so devices and connectors are refused. | Turn the connector capability back on to resume. | - | connectors | 2026-10-22 |
| CAPABILITY_UNAVAILABLE | 503 | Not available | A part this needs is not installed, so this cannot be done now. Nothing was saved. | Trying again will not help. Tell support the code. | none ~ Tell support the code | api | 2026-11-20 |
| CAPTURE_REFUSED | varies | Message not handled | That message could not be handled as asked. | Read the line shown, then try again. | - | capture | 2026-10-23 |
| CAPTURE_STORE_MISSING | 503 | Inbox not ready | Capture arrives after the next update. Nothing was stored; ask the sender to send it again after the update. | Ask your administrator to finish the update. | - | capture | 2026-11-07 |
| CASH_ROUNDING_STEP | 400 | Cash amount not accepted | This cash amount cannot be paid in coins in your country. | Take the nearest amount named in cash, or pay that part by card, and send the bill again. | - | chits | 2026-11-07 |
| CATALOGUE_NOT_EMPTY | 409 | Shop already has products | This shop already has products. | Start a starter list only on an empty shop. | - | till | 2026-10-23 |
| CATALOGUE_STORE_MISSING | 503 | Saved catalogues not ready | Catalogue saving arrives after the next update. Nothing was saved; the catalogue stays as it is. | Try again after the next update. | - | assist | 2026-11-07 |
| CATEGORIES_NOT_SET_UP | 500 | Categories not set up | Your categories could not be set up, so nothing was added. | Try again in a moment. | - | till | 2026-10-23 |
| CHANNEL_ADDRESS_TAKEN | 409 | Address already in use | That number or address is already in use. | Use another one, or ask the platform if it is yours. | - | channels | 2026-10-23 |
| CHANNEL_BAD_REQUEST | 400 | Channel details not valid | Something in the channel details is missing or not one we know. | Check the details and try again. | - | channels | 2026-10-23 |
| CHANNEL_NOT_SENDABLE | 400 | Channel not sendable | Only WhatsApp can be sent from here today. | Use WhatsApp. | action:fix-field ~ Use WhatsApp | crm | 2026-10-23 |
| CHANNEL_PLATFORM_ONLY | 403 | Only the platform can approve | Only the platform can mark a template approved. | Mark it as waiting; the platform will approve it. | - | channels | 2026-10-23 |
| CHANNEL_REFUSED | varies | Channel request refused | The channel request was refused. | Check the details and try again. | - | channels | 2026-10-23 |
| CHANNEL_STORE_MISSING | 503 | Channels not ready | Channels arrive after the next update. Nothing was changed. | Try again after the next update. | - | channels | 2026-11-07 |
| CHILD_NOT_FOUND | 404 | Business not found | We could not find that business. | Check its handle and try again. | - | network | 2026-10-23 |
| CHIT_AMOUNT_TOO_LARGE | 400 | Amount too large | A total, quantity or price is larger than a chit can hold, so nothing was saved. | Lower the amount, or split it into smaller chits. | action:fix-field ~ Lower the amount | chits | 2026-11-09 |
| CHIT_AND_ACTION_REQUIRED | 400 | Task and action needed | Say which task and what to do with it. | Send the task and the action. | - | actors | 2026-10-23 |
| CHIT_BAD_REQUEST | 400 | Chit request not accepted | That chit request could not be done. | Read the message, fix what it names and try again. | - | chits | 2026-10-23 |
| CHIT_CANNOT_WITHDRAW | 409 | Cannot withdraw | This chit cannot be withdrawn from where it is. | Raise a dispute on it if something is wrong. | - | chits | 2026-10-23 |
| CHIT_CONFLICT | 409 | Chit not in that state | The chit is not in a state that allows that. | Look at the chit again, then try once more. | - | chits | 2026-10-23 |
| CHIT_HAS_CREDIT_NOTE | 409 | Cannot withdraw | This bill has a credit note against it, so it cannot be cancelled or rejected yet. | Cancel the credit note first, then the bill. | - | chits | 2026-11-13 |
| CHIT_INVALID | 400 | Chit details not valid | Something on the chit is missing or not valid. | Read the list of fields it names, fix them and try again. | - | chits | 2026-10-23 |
| CHIT_NOT_A_BILL | 409 | Not a bill | Only a bill you received says what its goods are for. | Open a bill you received. | - | chits | 2026-10-23 |
| CHIT_NOT_DELIVERED | 503 | Chit not delivered | The reading arrived but its chit could not be delivered. | The device keeps the event and sends it again. | - | connectors | 2026-10-22 |
| CHIT_NOT_MIGRATED | 503 | Chits update still to run | This part of chits is not ready on this server yet. | Try again after the next update. | - | chits | 2026-10-23 |
| CHIT_NOT_PERMITTED | 403 | Not allowed on this chit | This login is not allowed to do that on this chit. | Ask the owner for the right access, or open the chit from the side that holds it. | action:ask-owner:owner ~ Ask the owner for access | chits | 2026-10-23 |
| CHIT_NO_BRIDGE_ID | 409 | Shop has no ChitBridge address | This shop has no ChitBridge address yet, so this cannot be recorded. | Open Settings, set the shop address, then send the bill again. | - | chits | 2026-10-23 |
| CHIT_PRIORITY_LOCKED | 409 | Customer priority already set | The customer priority on this chit is set once and cannot change. | Leave it as it is. | - | chits | 2026-10-23 |
| CHIT_REASON_REQUIRED | 400 | A reason is needed | An urgent priority needs a reason. | Write the reason and try again. | - | chits | 2026-10-23 |
| CHIT_REPLAY_DIFFERS | 409 | Bill number holds another sale | That bill number was already recorded for a different sale. | The bill stays on this counter, unsent; nothing is lost. | - | chits | 2026-11-13 |
| CHIT_TOO_MANY | 400 | Too many at once | That is more than can be done in one go. | Send fewer, then repeat for the rest. | - | chits | 2026-10-23 |
| CHIT_UNPROCESSABLE | 422 | Chit refused | That was understood but cannot be done as it stands. | Read the sentence shown and fix what it names. | - | chits | 2026-10-23 |
| CHIT_VALUE_NOT_ACCEPTED | 409 | Value not accepted | The database does not accept one of those values yet. | Try again after the next update. | - | chits | 2026-10-23 |
| CHIT_VOIDED | 409 | This bill was withdrawn | This bill is withdrawn or rejected, so it cannot be marked paid. | Open the bill to see its status. | - | chits | 2026-11-12 |
| CHOOSE_IDENTITY | 409 | Choose identity | That contact is on more than one account. | Choose the account you want. | - | signin | 2026-10-22 |
| CLAIM_RECORDED | 409 | Claim recorded | That claim is already recorded. | Nothing more to do: the points were moved. | none | reward-store | 2026-10-22 |
| CLIENT_ACCESS_FIRM_ONLY | 403 | Only an accountant firm can ask | Only an accountant firm can ask to work in the books of a business that is not a firm. Nothing was sent. | Sign in as the accountant firm, then ask the business. | - | network | 2026-12-27 |
| CLIENT_ACCESS_NEEDED | 422 | Say what you want to do | We could not send the request because it did not say what you want to do in their books. | Choose whether you post, prepare or only look, then send again. | action:fix-field ~ Choose what you want to do | network | 2026-12-27 |
| CLIENT_ACCESS_NOT_SWITCHED_ON | 503 | Asking for access is not on | Asking for access to the books of a business is not switched on here yet. Nothing was sent. | Try again after the next update. | - | network | 2026-12-27 |
| CLIENT_COSTS_NEEDED | 422 | Say yes or no for costs | We could not go on because it did not say whether costs and margins are included. | Choose yes or no for costs and margins, then send again. | action:fix-field ~ Choose yes or no for costs | network | 2026-12-27 |
| CLIENT_MSG_ID_INVALID | 400 | Message id not valid | We could not send that message because its id was not in the right form. | Try again, or tell support. | - | rail | 2026-11-21 |
| CLOSING_INVALID | 400 | Closing is not a whole number | Write the closing balance with no decimal point, in paise or cents. | Use a minus sign when the account is overdrawn. | action:fix-field ~ Write the closing balance without a decimal point | finance | 2026-12-02 |
| CODE_ISSUE_LIMIT | 429 | Too many codes | Five codes were made for this person in the last 15 minutes. | Wait a few minutes, then make a new one. | - | employee-code | 2026-10-24 |
| CODE_NOT_ASKED | 400 | No code asked for | Ask for a code first — none was sent to that phone or email at this shop. | Tap "Send code", then type the code you get. | - | catalogue | 2026-10-23 |
| CODE_SHOW_NOT_READY | 503 | Showing a code is not ready | This environment cannot show a first code yet, so none was made. | Add their e-mail, or try again later. | - | employee-code | 2026-10-24 |
| COMBO_INVALID | 400 | Combo needs groups | A combo needs at least one group, each with a name and options. | Add a group with an option and save again. | - | combo-templates | 2026-10-23 |
| COMBO_NAME_INVALID | 400 | Combo needs a name | A saved combo needs a name of up to 120 characters. | Type a name you will look for later. | - | combo-templates | 2026-10-23 |
| COMBO_PRICE_INVALID | 400 | Combo price not valid | The price must be a number and cannot be negative. | Type a price of 0 or more, or leave it empty. | - | combo-templates | 2026-10-23 |
| COMBO_PRICE_REQUIRED | 400 | Combo price needed | Give this combo a price before pushing it as a new product. | Set the price, then push again. | - | combo-templates | 2026-10-23 |
| COMBO_REFUSED | 400 | Combo refused | This combo cannot be saved as it stands. | Read the sentence shown and fix it. | - | combo-templates | 2026-10-23 |
| COMMENT_ONLY | 403 | Comment only | Your access is comment-only. | Ask the owner for edit access. | - | books | 2026-10-23 |
| CONFIRM_REMOVE | 400 | Confirm remove | Removing a person cannot be undone, so it needs your confirmation. | Confirm the removal to go on. | - | actors | 2026-10-22 |
| CONFORMANCE | 422 | Rule not met | That does not meet the platform's rules. | Change it to fit the rules, then try again. | - | governance | 2026-10-23 |
| CONNECTION_BAD_REQUEST | 400 | Cannot connect to yourself | You cannot connect to your own business. | Choose another business. | - | network | 2026-10-23 |
| CONNECTION_EXISTS | 400 | Already connected | A connection with this business already exists. | Open your connections to see where it stands. | - | network | 2026-10-23 |
| CONNECTOR_DEVICE_OFF | 409 | Connection switched off | This device connection is switched off. | Switch it on in the connector’s list. | - | connectors | 2026-10-23 |
| CONNECTOR_DOWN | 503 | Service not answering | An outside service is not answering, so this was not sent. It is kept. | Try again in a few minutes. | - | connectors | 2026-11-20 |
| CONNECTOR_FOLDER_NOT_FILED | 200 | Reading kept, folder not filed | The reading was kept, but it could not be put in its folder. | It is in your tasks; move it to the folder by hand. | - | connectors | 2026-11-12 |
| CONNECTOR_HAS_DEVICES | 409 | Connector has devices | This connector still has devices attached. | Remove its devices first, then delete it. | - | connectors | 2026-10-23 |
| CONNECTOR_HAS_NO_KEY | 400 | Connector has no key | This connector was set up without a key, so there is nothing to approve. | Download the kit again while signed in as the owner. | - | integrations | 2026-10-23 |
| CONNECTOR_IN_USE | 409 | Connector in use | This connector has raised records, so it cannot be deleted. | Switch its devices off instead. | - | connectors | 2026-10-23 |
| CONNECTOR_KEY_ADMIN_ONLY | 403 | Key reissue not allowed | Only the business admin or a manager can reissue a device key. | Ask the admin or a manager to do it. | - | connectors | 2026-10-23 |
| CONNECTOR_NAME_MISMATCH | 400 | Gateway name does not match | The gateway name you typed does not match. | Type the name exactly as it is shown. | - | connectors | 2026-10-23 |
| CONNECTOR_NOT_APPROVED | 403 | Connector not approved | This connector is waiting for approval. | Approve this PC in Settings, Integrations, Running connectors. | - | auth | 2026-10-31 |
| CONNECTOR_NOT_SET_UP | 503 | Service not set up | E-mail, WhatsApp or speech is not set up here, so this cannot be sent. | Ask support to set it up. | none ~ Tell support the code | connectors | 2026-11-20 |
| CONNECTOR_NO_EMAIL | 400 | No email to send to | The business has no email address to send the code to. | Add an email address in Settings, then ask again. | - | connectors | 2026-10-23 |
| CONNECTOR_PROOF_NOT_KEPT | 200 | Reading kept, picture not kept | The reading was kept, but its picture could not be saved. | The device may send the picture again. | - | connectors | 2026-11-12 |
| CONNECTOR_WRONG_TYPE | 409 | Wrong kind of connector | This door is only for ERP connectors. | Devices send their readings to the device door. | - | connectors | 2026-10-23 |
| CONSENT_UNREADABLE | varies | Consent unreadable | We could not read their consent, so nothing was sent. | Try again in a moment. | action:retry ~ Try again in a moment | whatsapp-out | 2026-10-22 |
| CONSENT_WITHDRAWN | 403 | Consent withdrawn | They took back their consent. | Do not message them on this channel. | none ~ Do not message them here | crm | 2026-10-23 |
| CONTACT_INVALID | 422 | Phone or email not usable | Enter one phone number or one email — not both, and in a form we can send to. | Check the number or the address and try again. | - | catalogue | 2026-10-23 |
| CONTAINER_STORE_MISSING | 503 | Product containers not ready | The container model arrives after the next update. Nothing was saved. | Try again after the next update. | - | assist | 2026-11-07 |
| COST_BLIND | varies | Cost blind | Your access does not include cost or price. | Ask the owner to give you Sees costs, or change availability only. | action:ask-owner:owner ~ Ask the owner for access | cost | 2026-10-22 |
| COUNTER_BAD_REQUEST | 400 | Counter request not valid | That counter request is missing something or is not right. | Check the name and try again. | - | counters | 2026-10-23 |
| COUNTER_CLOSED | 401 | Counter closed | This counter was closed or taken by another device, so it cannot bill. | Sign in here to take it back, or open a new counter. | - | auth | 2026-10-22 |
| COUNTER_HELD | varies | Counter held | That counter is open on another PC. | Close it there first, or take it over when asked. | - | counters | 2026-10-22 |
| COUNTER_NOT_MIGRATED | 503 | Counter update pending | Counters cannot be changed yet: a database update is still to arrive. | Try again after the next update. | - | counters | 2026-10-23 |
| COUNTER_SESSION_ONLY | 403 | Counters need a person | Counters are managed by a signed-in person, not by a key. | Sign in as the owner to change a counter. | - | counters | 2026-10-23 |
| COUNTRY_BASIS_NOT_BUILT | 400 | Tax basis not supported yet | That way of reporting tax is not built here yet, so nothing was saved. No return is worked on another basis. | Choose the basis marked as available, or ask your accountant. | - | country-setup | 2026-12-23 |
| COUNTRY_CHANGE_IS_NEW_ENTITY | 409 | Country and money are fixed | This business has already traded, so its country and currency cannot change. | Register a new business for the other country or currency. | - | country-setup | 2026-11-08 |
| COUNTRY_NOT_OFFERED | 422 | Country not open yet | That country is not open for new businesses yet. | Pick a country from the list. | - | country-setup | 2026-12-01 |
| COUNTRY_SETUP_BAD | 400 | Country setup answer not accepted | That answer cannot be saved: the country, money, year start, tax number or tax scheme is missing or not one we offer. | Fix the field named in the message and save again. | - | country-setup | 2026-11-06 |
| COUNTRY_SETUP_NOT_MIGRATED | 503 | Country setup not ready | Country setup arrives after the next update. Selling and the rail work meanwhile. | Carry on selling; come back after the update. | - | governance | 2026-10-23 |
| COUNTRY_SETUP_PENDING | 422 | Country setup pending | Finish the country setup before using the ledger. | Open Country setup and fill in time zone, tax registration, period and basis. | link:/settings.html#/country ~ Finish the setup | country-setup | 2026-10-22 |
| COUNTRY_SETUP_ZONE | 400 | Time zone needed | Pick the shop time zone from the ones offered for this country. | Choose one zone from the list shown. | - | country-setup | 2026-11-17 |
| COUNT_MOVED | 409 | The count moved | The count has changed since you looked, so nothing was accepted. | Open the bill again to see the new figure. | - | chits | 2026-11-21 |
| COVER_CONFLICT | 400 | Cover conflict | Going off would leave someone without cover. | Wait until the other person is back, or change who covers. | - | actors | 2026-10-22 |
| CREDIT_CLAIMS_TOO_MANY | 422 | Too many purchases to claim at once | This close would claim more than 5,000 purchases at once. Close an earlier period first. | Close the oldest open period, then this one. | link:/accounts.html#gstclose ~ Open the tax close | cb-accounting | 2026-12-04 |
| CREDIT_NOTE_BEFORE_BILL | 409 | Credit note dated before its bill | This credit note is dated before the bill it credits. A credit comes after the sale: fix the date on the note. | Fix the date on the note. | - | accounting | 2026-11-22 |
| CREDIT_NOTE_NEEDS_BILL | 422 | Credit note needs a bill | A credit note has to name a bill of yours that it takes back. | Pick the bill, then send the credit note again. | - | chits | 2026-11-21 |
| CREDIT_NOTE_NOT_CHECKED | 503 | Credit note not checked | This credit note could not be checked against its bill, so it was not saved. | Send it again; if it repeats, tell us. | - | chits | 2026-11-08 |
| CREDIT_NOTE_NOT_ISSUED | 409 | Credit note not issued | The note could not be issued, so the change was not applied on either side. | Try again; if it repeats, tell us. | - | accounting | 2026-11-08 |
| CREDIT_NOTE_NOT_JUDGED | 200 | Credit note not checked against a bill | This credit note was not checked against a bill. | Check that the credit is not more than the bill. | - | chits | 2026-11-08 |
| CREDIT_NOTE_OVER_BILL | 409 | Credit note too large | This credit note would credit more than the bill was for. | Credit no more than is left on the bill (the message says how much), or check the bill number. | - | chits | 2026-11-08 |
| CREDIT_RATE_UNKNOWN | 409 | Bill rate not found | The tax rate on the bill could not be read, so the credit note was not made. | Make the credit note from the bill itself. | - | accounting | 2026-12-26 |
| CREDIT_NOTE_REASON_MISSING | 422 | Credit note needs a reason | A credit note here must say why it is issued, so it was not sent. Nothing was saved. | Add a short reason, such as goods returned or price corrected, and send it again. | - | accounting | 2026-11-22 |
| CRM_BAD_REQUEST | 422 | Bad request | Some details were sent in the wrong form. | Send the fields as one JSON object, each once. | action:fix-field ~ Check the details and send again | crm | 2026-10-23 |
| CRM_NOT_MIGRATED | 503 | Crm not migrated | Follow-ups and call notes arrive after the next update. Nothing was saved. Write it down for now. | Try again after the next update. | none ~ Tell support the code | crm | 2026-11-07 |
| CTP_ADDRESS_CLASH | 409 | Id already used here | A different business here already uses that id, so the one you typed cannot be added under it. | Ask them to share their link, and tell us. | - | ctp | 2026-10-25 |
| CTP_ADDRESS_INVALID | 400 | Address not readable | That is not an address we can read. | Type it as id@domain, or paste the business's link. | - | ctp | 2026-10-25 |
| CTP_ADDRESS_UNKNOWN | 404 | No such business there | We do not deal with that domain, or nobody there has that id. | Check the address, or paste their shared link. | - | ctp | 2026-10-25 |
| CTP_CHIT_ID_TAKEN | 409 | Chit id already here | A chit with this id is already here, from a different sender. | Chit ids are minted once; the sender should mint a new id, not reuse one. | - | ctp | 2026-10-28 |
| CTP_CROSSING_REFUSED | 409 | Crossing refused | This business does not take chits from that installation. | The two installations must name each other as peers first. | - | ctp | 2026-10-23 |
| CTP_CROSSING_UNCHECKABLE | 503 | Crossing cannot be checked | We could not check whether this chit may cross, so we refused it. | Try again later; nothing was written. | - | ctp | 2026-10-23 |
| CTP_CROSS_DISPUTE | 409 | Retired: not raised | RETIRED 25 Oct 2026 — disputes now cross installations (RAIL-106), so this refusal is no longer given. | Nothing to do: open the dispute as usual. | - | ctp | 2026-10-25 |
| CTP_DRAFT | 409 | Draft stays here | A draft is not sent, and some of its copies belong to another system. | Send it for real, or keep only this system's copies. | action:fix-field ~ Send it for real | rail | 2026-10-28 |
| CTP_ENVELOPE_REFUSED | 409 | Envelope refused | The chit did not open here: its signature or its contents were refused. | Check the sending installation signs with the key it publishes. | - | ctp | 2026-10-23 |
| CTP_EVENT_ATTACHMENT_UNREADABLE | 502 | File not taken | The file announced for this chit could not be fetched or did not arrive as announced, so it was not stored. | The sending installation tries again; check it is reachable. | - | ctp | 2026-10-25 |
| CTP_EVENT_BAD | 400 | Change not readable | The change sent for this chit could not be read. | The sending installation must send a status or a message with its sequence. | - | ctp | 2026-10-25 |
| CTP_EVENT_CHANGE_NOT_APPLIED | 409 | Change not applied here | The other side’s change could not be applied here. They can propose it again. | Check the lines on this side; the sender can propose again. | - | ctp | 2026-10-25 |
| CTP_EVENT_NOT_YET | 404 | Not here yet | What this change refers to has not arrived on this installation yet, so it was not applied. | The sender tries again in order. | - | ctp | 2026-10-25 |
| CTP_EVENT_NO_CHIT | 404 | Chit not held here | This business holds no copy of that chit, so the change was not applied. | Check the chit was delivered here first. | - | ctp | 2026-10-25 |
| CTP_EVENT_NO_DISPUTE | 404 | Dispute not held here | This installation holds no such dispute for that business, so the change was not applied. | The dispute must reach this side first; the sender tries again. | - | ctp | 2026-10-25 |
| CTP_EVENT_PARTY_MISMATCH | 409 | Not a party to this chit | The sender is not one of the businesses on this chit, or not one of its installation's, so its change was refused. | Check the business is added with the right address. | - | ctp | 2026-10-25 |
| CTP_EVENT_PARTY_UNKNOWN | 404 | Business not known here | No business here stands for the sender, so its change could not be applied. | Add the business by its address first. | - | ctp | 2026-10-25 |
| CTP_EVENT_TOO_LARGE | 413 | File too large | The file is larger than the limit, so it was not taken. | Send a smaller file (the limit is 6 MB). | - | ctp | 2026-10-25 |
| CTP_MANIFEST_UNAVAILABLE | 500 | Manifest unavailable | This installation could not say who it is just now. | Try again later. | - | ctp | 2026-10-23 |
| CTP_NOT_AN_ENVELOPE | 400 | Not a CTP envelope | This is not a chit this door understands. | Send a CTP/1 envelope. | - | ctp | 2026-10-23 |
| CTP_NOT_A_QUERY | 400 | Not a CTP query | This is not a question this door understands. | Send a CTP/1 query. | - | ctp | 2026-10-23 |
| CTP_NOT_THIS_INSTALLATION | 409 | Asked the wrong installation | This installation is not the one the question was for; the address held for it is out of date. | Refresh the network directory and ask again. | - | ctp | 2026-10-25 |
| CTP_NO_INSTALLATION | 400 | No installation named | The message does not say which installation sent it. | Send it from an installation that names itself. | - | ctp | 2026-10-23 |
| CTP_NO_RECIPIENT | 400 | No recipient named | The chit does not say which business it is for. | Name the recipient by its bridge id. | - | ctp | 2026-10-23 |
| CTP_NO_SENDER | 400 | No sender named | The chit does not say which business sent it. | The sending installation must name its sender. | - | ctp | 2026-10-23 |
| CTP_PEER_HOSTED_HERE | 409 | Installation is hosted here | That installation lives on this server, so its chits must not come over the internet. | Deliver it locally. | - | ctp | 2026-10-23 |
| CTP_PEER_INACTIVE | 409 | Not sent | That business's system is switched off, so nothing was sent or saved. | Ask the operator if it is coming back. | none ~ Ask the operator | ctp | 2026-10-25 |
| CTP_PEER_KEY_UNREADABLE | 403 | Peer's key cannot be read | We could not read the other installation's public key, so we cannot trust the message. | Check the other installation's manifest is reachable. | - | ctp | 2026-10-23 |
| CTP_PEER_REFUSED | 403 | Installation not known | We do not deal with that installation. | The owners of both installations must agree to connect first. | - | ctp | 2026-10-23 |
| CTP_QUERY_FAILED | 500 | Question failed | This installation could not answer just now. | Try again later. | - | ctp | 2026-10-23 |
| CTP_QUERY_REFUSED | 403 | Question refused | The question was not signed by the installation that sent it. | Check the asking installation signs with the key it publishes. | - | ctp | 2026-10-23 |
| CTP_RECIPIENT_NOT_HERE | 404 | Recipient not here | There is no active business here with that bridge id. | Check the address of the business. | - | ctp | 2026-10-23 |
| CTP_REFUSED | 409 | Not delivered | The other business's system did not take its copy of this chit. Nothing was written. | Check the business and its address, then send again. If it keeps happening, check the two systems name each other as peers. | action:fix-field ~ Check the business and its address | rail | 2026-10-28 |
| CTP_SEARCH_TOO_SHORT | 400 | Search too short | Enter at least 2 characters to search. | Type a little more of the name. | - | ctp | 2026-10-25 |
| CTP_SENDER_NOT_AN_ID | 400 | Sender not named by an id | The chit names the business that sent it by something that is not an id. | The sending installation must name its sender by id. | - | ctp | 2026-10-28 |
| CTP_SENDER_NOT_THEIRS | 403 | Sender not theirs to name | The chit names a sender that does not belong to the installation that signed it. | The sending installation may only send for its own businesses. | - | ctp | 2026-10-28 |
| CTP_SENDER_UNCHECKABLE | 503 | Sender cannot be checked | We could not check whose business the sender is, so we did not take the chit. | Try again later. | - | ctp | 2026-10-28 |
| CTP_STORE_FAILED | 500 | Could not store the chit | This installation could not store the chit just now. | Try again later; it was not written. | - | ctp | 2026-10-23 |
| CTP_PARTY_UNLISTED | 503 | Cannot be taken yet | The other installation has that business marked somewhere it does not list, so nothing was taken. | Ask the person who looks after that installation to check where the business is listed. | none ~ Tell support the code | ctp | 2026-12-27 |
| CTP_TRY_LATER | 503 | Try again later | That could not be checked just now, so nothing was decided. | Try again in a moment. | none ~ Tell support the code | ctp | 2026-12-27 |
| CTP_UNKNOWN_QUESTION | 400 | Unknown question | This installation does not answer that question. | Ask to resolve a business or for its catalogue. | - | ctp | 2026-10-23 |
| CTP_UNREACHABLE | 502 | The other installation did not answer | We could not reach the other business's system, so nothing was sent or saved. | Send it again when they are back. | none ~ Tell support the code | ctp | 2026-10-25 |
| CTP_UNRESOLVABLE | 503 | Could not reach the other side | We could not find where one party of this chit is kept, so nothing was written. | Try again in a moment. | none ~ Tell support the code | ctp | 2026-11-12 |
| CTP_VERSION_UNSUPPORTED | 400 | Version not read | This installation reads CTP/1, any minor version; the message is of another major version. | The sending installation must send a CTP/1 message (minor versions and extra fields are fine). | - | ctp | 2026-11-06 |
| TAX_NUMBER_AT_COUNTRY_SETUP | 422 | Tax number is set in Country setup | The business number is set in Country setup, not on this screen. | Open Country setup and change it there. | - | entities | 2026-12-16 |
| CURRENCY_ENTITY_ONLY | 403 | Currency is the business’s | The currency your prices are written in belongs to the business. | Ask whoever runs the account to change it in Settings. | - | entities | 2026-10-22 |
| CURRENCY_MALFORMED | varies | Not a currency code | That is not a currency code. | Use the three-letter code, like SGD. | - | govresolve | 2026-10-22 |
| CURRENCY_MISMATCH | 409 | Wrong currency | One amount is in a different currency from this document or account, so nothing was saved. | Use the currency of this document or account, or leave the currency out; an amount is never converted. | action:fix-field ~ Use this document's currency | chits | 2026-11-09 |
| CURRENCY_NEEDED | 400 | Statement currency needed | Say which currency this statement is in. Nothing is assumed. | Pick the currency and send it again. | action:fix-field ~ Pick the currency | books | 2026-11-17 |
| CURRENCY_NOT_ALLOWED | varies | Currency not available | That currency is not available for this business. | Choose one of the currencies listed. | - | govresolve | 2026-10-22 |
| CURRENCY_NOT_THE_LEDGERS | 422 | Wrong money for this ledger | This payment is in a different money from the ledger's. | Use the ledger's own money. | action:fix-field ~ Use the ledger's own money | books | 2026-10-23 |
| CURRENCY_REQUIRED | 400 | Currency required | Say which money their price list is in, then send again. | Choose their money on the order, then send it again. | - | chits | 2026-10-25 |
| CURSOR_INVALID | 400 | Page marker not valid | That page marker did not come from this list. | Start again from the newest statements. | action:refresh ~ Start from the newest | books | 2026-11-17 |
| CURSOR_STALE | 400 | The list changed | The list changed, so it starts again from the top. | Reload the page of clients. | - | books-grants | 2026-12-03 |
| CYCLE | 409 | Would loop | A network cannot sit under one of its own members. | Choose a different network to join. | - | network | 2026-10-23 |
| DATE_INVALID | 400 | Date not valid | That date is not a real day. | Use the day as YYYY-MM-DD, for example 2026-10-03. | action:fix-field ~ Write the date as YYYY-MM-DD | books | 2026-11-08 |
| DB_CONNECTION_LOST | 503 | Database unavailable | The connection was lost. Nothing was saved. | Try again in a moment. | none ~ Tell support the code | platform | 2026-11-07 |
| DEBIT_NOTE_NEEDS_ACCEPT | 409 | A debit note is issued on acceptance | A debit note cannot be sent by hand. Propose the new price on the bill; the one who pays accepts it, and the note is issued then. | Propose the new price on the bill. | - | accounting | 2026-11-08 |
| DEBIT_NOTE_NO_BILL | 422 | No such bill | There is no booked bill with that reference from this supplier, so a debit note cannot be raised against it. | Check the bill reference on the supplier's bills and try again. | action:fix-field ~ Check the bill reference | accounting | 2026-11-20 |
| DEBIT_NOTE_NO_TOTAL | 422 | Debit note has no total | The debit note has no total to check against the bill. Nothing was posted. | Give the debit note its total and try again. | action:fix-field ~ Give the debit note its total | accounting | 2026-11-21 |
| DEBIT_NOTE_BILL_DIFFERS | 422 | The bill and the books do not match | What this bill booked under reverse charge cannot be matched to the bill, or to the notes already on it, so nothing was posted. | Reverse the bill and enter it again; if its month is closed or its return is filed, your accountant corrects it with a journal entry. | none ~ Correct the bill first | accounting | 2026-12-26 |
| DEBIT_NOTE_WHICH_LINE | 422 | Which line of the bill | Which line of the bill is this about? Say it for each line of the note. Nothing was posted. | Pick the bill line for each line of the note, then save again. | none ~ Pick the bill line | accounting | 2026-12-26 |
| DEBIT_NOTE_TOO_BIG | 422 | Debit note above the bill | The debit note is more than the bill still owes. | Lower the note to what is still open on that bill. | action:fix-field ~ Lower the note | accounting | 2026-11-20 |
| DEFINITIONS_NOT_MIGRATED | 503 | Definitions not set up | Definitions arrive after the next update. Nothing was saved. | Try again after the next update. | - | definitions | 2026-11-07 |
| DEFINITION_CITED | 409 | Slab still in use | Products or categories still use this slab. | Choose the slab that takes over, then retire this one. | - | definitions | 2026-10-23 |
| DEFINITION_GOVERNED | 403 | Set by the country | This slab is set by your country and cannot be changed here. | To differ from it, add a slab of your own. | - | definitions | 2026-10-23 |
| DEFINITION_INCOMPLETE | 422 | Rule has no value | This rule has no value yet, so it would do nothing. | Fill in the value, then save again. | - | definitions | 2026-10-23 |
| DEFINITION_NAME_TAKEN | 409 | Name already used | You already have one of this kind with that name. | Choose another name. | - | definitions | 2026-10-23 |
| DEFINITION_STALE | 409 | Changed by someone else | Someone saved this definition after you opened it, so your save was not written over theirs. | Open it again, check the new version and redo your change. | - | definitions | 2026-11-12 |
| DEFINITION_TAKEOVER_NOT_LIVE | 400 | Slab cannot take over | The slab chosen to take over is not a live slab here. | Choose one of your live slabs. | - | definitions | 2026-10-23 |
| DEFINITION_TAKEOVER_SAME | 400 | Same slab chosen | The slab chosen to take over is the one being retired. | Choose a different slab. | - | definitions | 2026-10-23 |
| DEP_METHOD_POSTED | 422 | Depreciation method already used | This asset has depreciation posted, so its method cannot be changed. | Reverse its depreciation first if the method was wrong, then choose again. | action:fix-field ~ Reverse its depreciation first | books | 2026-12-03 |
| DEVICE_MISMATCH | 401 | Device mismatch | This sign-in belongs to another device. | Sign in again on this device. | - | auth | 2026-10-22 |
| DEVICE_REVOKED | 401/403 | Device revoked | The owner removed this device. | Ask the owner to add it again. | - | person-session | 2026-10-22 |
| DEVICE_TO_REFUSED | 403 | Device may not send there | A device can send only to its own shop and the shop’s own customers or suppliers. | Send to one of those, or leave the recipient out. | - | connectors | 2026-10-22 |
| DISPUTES_NOT_SET_UP | 200 | Disputes not set up yet | Disputes are not switched on on this server yet, so there are none to show. | Nothing to do; they will appear once the update has run. | - | chits | 2026-10-23 |
| DISPUTES_TABLE_MISSING | 500 | Disputes not set up | Disputes are not set up on this server yet. | Tell us; the update has to be run. | - | chits | 2026-10-23 |
| DISPUTE_ALREADY_RESOLVED | 400 | Dispute already resolved | That dispute is already resolved. | Nothing more to do. | - | chits | 2026-10-23 |
| DISPUTE_EXISTS | 400 | Dispute already open | You already have an open dispute of that kind on this chit. | Open the existing dispute instead. | - | chits | 2026-10-23 |
| DISPUTE_TARGET_NOT_PARTY | 400 | Not a party to the dispute | That business is not a party to this dispute. | Pick one of the parties listed on the dispute. | - | chits | 2026-10-23 |
| DSP | varies | Dsp | Not an error. DSP stands for the Disputes folder. | Nothing to do. | none | folder-inventory | 2026-10-22 |
| DUES_UNKNOWN | 409 | Dues not read | We could not read what this party owes just now, so it was not removed. | Try again in a moment. | action:retry ~ Try again in a moment | crm | 2026-11-30 |
| DUPLICATE_PARTY | 409 | Duplicate party | Another party on your list already has this tax number. | Check the number, or open the party that holds it. | action:fix-field ~ Open the party that holds it | relationships | 2026-10-22 |
| EDGE_NOT_FOUND | 404 | Connection not found | We could not find that connection. | Refresh the list; it may have been removed. | - | network | 2026-10-23 |
| EMAIL_DELIVERY_NOT_CONFIGURED | 503 | Email delivery not configured | This shop cannot e-mail a first code yet, so nothing was changed. | Set up e-mail sending first. | - | employee-code | 2026-10-22 |
| EMAIL_TAKEN | 409 | Email taken | That e-mail already signs in to another account. | Use the person's own e-mail, or leave it empty. | - | actors | 2026-10-22 |
| EMAIL_UNAVAILABLE | 409 | E-mail not available | That e-mail cannot be used for this person. | Use the person's own e-mail, or leave it empty. | - | actors | 2026-11-12 |
| EMPLOYEE_EMAIL_REQUIRED | 400 | Employee email required | This person needs an e-mail address for the first code. | Add their e-mail, then try again. | - | employee-code | 2026-10-22 |
| ENTITY_BAD_REQUEST | 400 | Request not usable | What was sent is missing something or cannot be used. | Read the sentence shown, fix it and try again. | - | entities | 2026-10-23 |
| ENTITY_CLASH | 409 | Clashes with what is recorded | That clashes with what is already recorded. | Read the sentence shown, then pick another. | - | entities | 2026-10-23 |
| ENTITY_EMAIL_TAKEN | 409 | Email already used | A shop with that email already exists. | Use another email. | - | governance | 2026-10-23 |
| ENTITY_NOT_MIGRATED | varies | Update still to run | This part is not ready on this server yet. | Try again after the next update. | - | entities | 2026-10-23 |
| ENTITY_QUOTA | 409 | Shop limit reached | This installation cannot add another shop on its plan. | Choose a plan with room for more shops. | - | governance | 2026-10-23 |
| ENTITY_SEALED | 403 | Protected business | This business is protected and cannot be erased. | Nothing to do: protected businesses stay. | - | entities | 2026-10-23 |
| ENTRY_BANK_LINE_CHANGES | 409 | Bank line would change | This entry answers a bank statement line, so its bank ledger, side, amount and date stay as they are. Nothing was changed. | Undo the line on the Bank page, then post it again. | link:/accounts.html#bank ~ Open the Bank page | books | 2026-12-29 |
| ENTRY_HAS_REPAYMENTS | 409 | Instalments still live | This loan has instalments. Reverse its instalments first. | Reverse the loan instalments, newest first, then reverse the loan. | action:open-blocker ~ Open the loan instalments | books | 2026-11-18 |
| ENTRY_MONTH_SIGNED_OFF | 409 | Month signed off | The bank statement for this month is signed off, so the entry was not changed. | Re-open the sign-off on the Bank page, then correct the entry. | link:/accounts.html#bank ~ Open the Bank page | books | 2026-12-29 |
| ENTRY_OF_LIVE_BILL | 409 | Bill still live | This entry is a bill that is still live. Make a credit note instead. | Open the bill and make a credit note to take it back. | action:open-blocker ~ Open the bill | books | 2026-11-14 |
| ERR | 500 | Something went wrong | Something went wrong on our side. Try again in a moment. | If it keeps happening, tell us the request id. | - | network | 2026-10-23 |
| EVENTS_NOT_SIGNED_IN | 401 | Not signed in to live updates | Sign in to get live updates. | Sign in, then try again. | - | events | 2026-10-23 |
| EVENTS_TICKET_REFUSED | 401 | Live updates link expired | The live-updates link has run out. Reload the page to connect again. | Reload the page. | - | events | 2026-10-23 |
| EVENT_REF_REUSED | 409 | Reference already used | That reference or bank line is already used, so nothing was posted this time. | Open the earlier record and check it first. Change it only if it is wrong. A reversed bank line can be added again with the same details, except one recorded as a payment: record that one under Receivables or Payables. | action:open-blocker ~ Check the earlier record | accounting | 2026-11-20 |
| EXISTS | 409 | Already asked or connected | You have already asked, or are already connected. | Open the connection to see where it stands. | - | network | 2026-10-23 |
| FILE_EMPTY | 400 | File is empty | The file is empty. | Pick the statement file again. | action:fix-field ~ Pick the statement file again | books | 2026-11-17 |
| FILE_NAME_NEEDED | 400 | File name needed | Give the file a name of 1 to 200 characters. | Name the file and send it again. | action:fix-field ~ Name the file | books | 2026-11-17 |
| FILE_NOT_KEPT | 503 | File not kept | The file could not be kept. Nothing was added. | Try again in a minute. | none ~ Tell support the code | books | 2026-11-17 |
| FILE_NOT_OPENED | 503 | File not opened | The kept file could not be opened. Nothing was lost. | Try again in a minute. | none ~ Tell support the code | books | 2026-11-17 |
| FILE_TOO_LARGE | 413 | File too large | That file is over 6 MB, which is more than a statement should be. | Send a shorter period, or split the file. | action:fix-field ~ Send a shorter period | books | 2026-11-17 |
| FILE_TYPE_NOT_KEPT | 415 | File type not kept | Only statement files saved as CSV, OFX, QFX, QIF or plain text can be kept here. | Export the statement as CSV and send that. | action:fix-field ~ Export the statement as CSV | books | 2026-11-17 |
| FILING_PERIOD_NOT_SAID | 422 | Filing period not said | Say first whether you file GST every month or every quarter. Nothing was filed. | Typed sales and bank income count from December 2026, so the return needs this answer first. | link:/settings.html#/country ~ Say how often you file | books | 2026-12-14 |
| FILTER_INVALID | 400 | Invalid filter | A date or a person in the list's filter is not a value it can use. | Use a real day (2026-11-12) for a date and a person's id for assigned_to. | - | chits | 2026-11-12 |
| FILTER_VALUE_NOT_ALLOWED | 422 | Not a filter of the list | That is not a filter this list offers; pick one from the list. | Pick one of the filters shown. | - | books-grants | 2026-12-04 |
| FIRM_DIRECTION | 409 | Connected the other way round | These two businesses are already connected the other way round: the firm is always the one that looks after the books. | Open your requests to see where it stands. | - | network | 2026-11-28 |
| FLAGS_NOT_MIGRATED | 503 | Notes not switched on | Private notes are not switched on yet. | Try again later. | - | accounting | 2026-11-17 |
| FLAG_ALREADY_SHARED | 409 | Already bookmarked | This record is already bookmarked for your organisation. | Nothing to do. | - | accounting | 2026-11-17 |
| FLAG_CHANGE_REFUSED | 409 | Change not allowed | That change is not allowed. | Open the list again. | - | accounting | 2026-11-17 |
| FLAG_IDS_REQUIRED | 422 | Choose a record | Choose at least one record. | Choose a record. | - | accounting | 2026-11-17 |
| FLAG_IDS_TOO_MANY | 422 | Too many records | Flag 200 records at a time or fewer. | Choose fewer records. | - | accounting | 2026-11-17 |
| FLAG_ID_INVALID | 422 | Record not valid | That record is not valid. | Open the screen again. | - | accounting | 2026-11-17 |
| FLAG_KIND_INVALID | 422 | Bookmark or note | A flag is a bookmark or a note. | Choose Bookmark or Note. | - | accounting | 2026-11-17 |
| FLAG_LABEL_INVALID | 422 | Label not valid | The label must be plain text, 1 to 80 characters, with no < or >. | Open the screen again. | - | accounting | 2026-11-17 |
| FLAG_NOTE_REQUIRED | 422 | Write the note | Write the note before you save it. | Type the note. | - | accounting | 2026-11-17 |
| FLAG_NOTE_TOO_LONG | 422 | Note too long | A note can be at most 1000 characters. | Shorten the note. | - | accounting | 2026-11-17 |
| FLAG_NOT_A_NOTE | 409 | Not a note | Only a note can be resolved. Remove a bookmark when you are done. | Remove the bookmark. | - | accounting | 2026-11-17 |
| FLAG_NOT_FOUND | 404 | Not found | We could not find that. | Open the list again. | - | accounting | 2026-11-17 |
| FLAG_NOT_YOURS | 403 | Not yours to change | Only the person who wrote it, or the owner, can change this. | Ask the person who wrote it. | - | accounting | 2026-11-17 |
| FLAG_ONE_NOTE | 422 | One record at a time | A note goes on one record at a time. | Write the note on one record. | - | accounting | 2026-11-17 |
| FLAG_PERIOD_INVALID | 422 | Dates not valid | Give the period as two dates, year-month-day. | Give two dates. | - | accounting | 2026-11-17 |
| FLAG_REMOVED | 409 | Already removed | This was removed. It cannot change. | Add a new one. | - | accounting | 2026-11-17 |
| FLAG_REPLIES_NOT_MIGRATED | 503 | Replies not switched on | Replies on notes are not switched on yet. | Try again later. | - | accounting | 2026-11-17 |
| FLAG_REPLY_INVALID | 422 | Reply not valid | A reply is plain text: no < or >. | Remove the markup. | - | accounting | 2026-11-17 |
| FLAG_REPLY_REFUSED | 409 | No reply now | This note cannot take a reply now. | Open the note again, or share it with your firm first. | - | accounting | 2026-11-17 |
| FLAG_REPLY_REQUIRED | 422 | Write your reply | Write your reply before you send it. | Type the reply. | - | accounting | 2026-11-17 |
| FLAG_REPLY_TOO_LONG | 422 | Reply too long | A note can be at most 1000 characters. | Shorten the reply. | - | accounting | 2026-11-17 |
| FLAG_SUBJECT_UNKNOWN | 422 | Cannot be flagged | That kind of record cannot be flagged. | Open the screen again. | - | accounting | 2026-11-17 |
| FLAG_VISIBILITY_INVALID | 422 | Who sees it | Choose who sees it: your organisation, or only you. | Choose who sees it. | - | accounting | 2026-11-17 |
| FOLDER_BAD_REQUEST | 400 | Folder request not accepted | That folder request could not be done. | Read the message, fix what it names and try again. | - | folders | 2026-10-23 |
| FOLDER_INVALID | 400 | Folder details not valid | The folder name or id is missing or not valid. | Give the folder a name of 1 to 60 characters, then try again. | - | folders | 2026-10-23 |
| FOLDER_IS_VIEW | 400 | Not a place for chits | That folder shows what its rule matches, so nothing can be moved into it. | Move the chit to a filing folder instead. | - | folders | 2026-10-22 |
| FOLDER_NOT_MIGRATED | 503 | Folders update still to run | This part of folders is not ready on this server yet. | Try again after the next update. | - | folders | 2026-10-23 |
| FOLDER_WRONG_SIDE | 400 | Folder on the other track | A Task folder holds chits that came to you; an Order folder holds chits you sent. | Pick a folder on the chit's own track. | - | folders | 2026-10-22 |
| FORMS_ALREADY_SIGNED | 409 | Form already signed | This form is already signed. | Open it to see who signed it. | - | forms | 2026-10-23 |
| FORMS_BAD_CONTEXT | 400 | Not a deal | That is not a deal. | Pick the deal from the list. | - | forms | 2026-10-23 |
| FORMS_BAD_REQUEST | 400 | Form not done | The form could not be filled in or signed as asked. | Check what is missing, then try again. | - | forms | 2026-10-23 |
| FORMS_NOT_FOUND | 404 | Form not found | We could not find that form. | Go back to the list of forms and pick again. | - | forms | 2026-10-23 |
| FORMS_NOT_PARTICIPANT | 403 | Not on this chit | Your shop is not on that chit, so the form cannot be filed there. | Pick a chit your shop is on. | - | forms | 2026-10-23 |
| FORMS_REFUSED | varies | Form refused | The form could not be done. | Try again, or ask the person who set it up. | - | forms | 2026-10-23 |
| FORMS_STORE_MISSING | 503 | Forms not set up | Forms arrive after the next update. No form can be issued or read yet. | Ask the platform operator to set them up. | - | forms | 2026-11-07 |
| FORM_NOT_READY | 400 | Form not ready | The form is missing some details it needs. | Fill in the fields listed, then try again. | - | forms | 2026-10-23 |
| FX_RATE_MISSING | 422 | Exchange rate missing | There is no exchange rate for that day. | Add the rate for that day, then try again. | action:fix-field ~ Add the rate for that day | forms | 2026-10-22 |
| FX_RATE_OF_DAY | varies | Fx rate of day | Not an error. This note shows the exchange rate used for that day. | Nothing to do. | - | forms | 2026-10-22 |
| FY_FIXED_AFTER_BOOKS | 409 | Financial year is fixed | The financial year does not change once the shop has bills or books entries. | Register a new business if the year was set wrongly. | - | country-setup | 2026-11-21 |
| GOV_BAD_REQUEST | 400 | Needs one more answer | Something needed is missing. | Read the question shown and answer it. | - | governance | 2026-10-23 |
| GOV_CONFLICT | 409 | Clashes with what is recorded | That clashes with what is already recorded. | Reload the page and try again. | - | governance | 2026-10-23 |
| GOV_NOT_AVAILABLE | 503 | Not available yet | That is not available on this installation yet. | Try again after the next update. | - | governance | 2026-10-23 |
| GOV_REFUSED | 422 | Could not be done as sent | That could not be done as it was sent. | Check what was sent and try again. | - | governance | 2026-10-23 |
| GRANT_READ_ONLY | 403 | Read only | An auditor can read these books, never change them. | Ask the owner of the books to make the change. | - | network | 2026-11-14 |
| GRANT_ROUTE_NOT_LISTED | 403 | Not open to this access | This is not part of this access. | Use one of the reports the consent screen lists. | - | network | 2026-11-14 |
| GROUPS_NOT_MIGRATED | 409 | Groups not set up | Named groups arrive after the next update. Groups cannot be named or listed yet. | Try again after the next update. | none ~ Try after the next update | crm | 2026-11-07 |
| GSTR_REFUSED | 422 | Return cannot be built | The GST return could not be built. The reason is shown. | Check the shop's GSTIN in Country setup, then try again. | link:/settings.html#/country ~ Finish the setup | tax | 2026-11-05 |
| HANDOFF_STORE_MISSING | 503 | ERP handoffs not ready | The ERP handoff arrives after the next update. Nothing was sent. | Try again after the next update. | - | assist | 2026-11-07 |
| HASH_MISMATCH | 422 | File arrived changed | The file arrived changed, so it was not kept. | Pick the file again. | action:fix-field ~ Pick the file again | books | 2026-11-17 |
| HAS_DUES | 409 | Open dues | There are open dues on this party. | Settle the dues first, then remove them. | action:open-blocker ~ Open the dues | crm | 2026-10-23 |
| HAS_PARENT | 409 | Already in a network | That business is already in a network, and a business can be in one at a time. | Remove it from that network first. | - | network | 2026-10-23 |
| HELD_NOT_ALLOWED | 422 | Not a view of the list | Show Mine, Unassigned, Everyone, or one colleague. | Pick one of the tabs. | - | books-grants | 2026-12-03 |
| IDEMPOTENCY_CONFLICT | 422 | Idempotency conflict | This was already sent once, with different details. | Start it again; the new try goes as its own. | action:retry ~ Start it again | idempotency | 2026-10-22 |
| IDEMPOTENCY_IN_PROGRESS | 409 | Idempotency in progress | This is still being done. | Wait a moment and look before sending it again. | action:refresh ~ Check the list | idempotency | 2026-10-22 |
| IDEMPOTENCY_KEY_REQUIRED | 422 | Idempotency key required | The order came without its one-time mark, so nothing was sent. | Reload the shop page and try again. | action:refresh ~ Reload the list | idempotency | 2026-10-23 |
| IDOC_CONSENT_REQUIRED | 400 | Idoc consent required | Someone else's Aadhaar can be recorded only with their agreement. | Confirm they agreed, or ask them to enter it from their own profile. | - | identity-docs | 2026-10-22 |
| IDOC_EMPLOYER_ONLY | 403 | Idoc employer only | Your employer records this document after checking it against the original. | Add your mobile and e-mail here; a code confirms them. | - | identity-docs | 2026-10-22 |
| IDOC_INVALID_VALUE | 400 | Document number not valid | That does not look like the document you chose. | Check the number and try again. | - | identity-docs | 2026-10-24 |
| IDOC_NOT_CODE_VERIFIED | varies | Idoc not code verified | Only a mobile number or an e-mail is confirmed by a code. | Your employer checks the other documents. | - | iddoc-verify | 2026-10-22 |
| IDOC_NOT_FOUND | 404 | Idoc not found | That document is not on file yet. | Add it first, then ask for a code. | - | identity-docs | 2026-10-22 |
| IDOC_NOT_MIGRATED | 503 | Idoc not migrated | Identity records arrive after the next update. Nothing was saved; the owner can still sign in by e-mail. | Try again later. | - | identity-docs | 2026-11-07 |
| IDOC_NO_CODE | 400 | Idoc no code | No code has been asked for yet. | Ask for a code first. | - | iddoc-verify | 2026-10-22 |
| IDOC_REFUSED | varies | Document request refused | That could not be done. | Read the message shown: it says why. | - | identity-docs | 2026-10-24 |
| IDOC_SUBJECT_FORBIDDEN | 403 | Not your co-assist | That person is not one of your co-assists. | Only the account owner can record a document for their own co-assists. | - | identity-docs | 2026-10-24 |
| IDOC_UNKNOWN_DOCUMENT | 400 | Document not recognised | That document is not offered for your country. | Pick one from the list. | - | identity-docs | 2026-10-24 |
| IDOC_VALUE_UNAVAILABLE | varies | Idoc value unavailable | The saved number or e-mail cannot be read. | Enter it again, then ask for a code. | - | iddoc-verify | 2026-10-22 |
| IMPORT_RUNNING | 409 | Import still running | An import of this shop is still running. Nothing was imported. | Wait for it to finish, then send the file again. | action:retry ~ Send the file again | connect | 2026-12-22 |
| INR | varies | Inr | Not an error. INR stands for the rupee. | Nothing to do. | - | locale.browser | 2026-10-22 |
| INTEGRATION_BAD_REQUEST | 400 | Request not usable | Something this needs is missing or not valid. | Check the order or the fields named, then send it again. | action:fix-field ~ Check the fields named | integrations | 2026-10-23 |
| INTERNAL | 500 | Something went wrong | This did not work, and the fault is on our side. Try again in a moment. | If it keeps happening, tell us the request id. | none ~ Tell support the code | api | 2026-10-22 |
| INVALID_ACTION | 400 | Action not understood | That is not something this can do. | Send pool, or push with a colleague. | - | actors | 2026-10-23 |
| INVALID_ASSIGNEE | 400 | Default person not allowed | The default person must be able to take tasks. | Pick a person with Act or Manager access. | - | actors | 2026-10-23 |
| INVALID_CHARACTER | 400 | Odd character | What was sent holds a character that cannot be saved. It often comes from pasting out of a PDF or from a scanner. | Remove the odd character, or type that part again. | - | server | 2026-10-31 |
| INVALID_DELEGATE | 400 | Cover not allowed | That person cannot cover. | Pick someone else who can take tasks. | - | actors | 2026-10-23 |
| INVALID_INPUT | 422 | Input not valid | Some of what was sent is missing or not valid. | Fix the fields listed and send it again. | action:fix-field ~ Fix the fields listed | validate | 2026-10-22 |
| INVALID_JSON | 400 | Request not readable | What was sent could not be read. It may be cut off. | Check it is complete, then send it again. | action:fix-field ~ Check it is complete and send again | server | 2026-10-31 |
| INVALID_KEY_REQUEST | 400 | Key request not valid | That key cannot be made as asked. | Pick a listed kind, and revoke a key if you have twenty. | - | keys | 2026-10-22 |
| INVITE_LIMIT | 429 | Too many invitations | You have sent a lot of invitations, or that address was invited a short while ago. | Try again tomorrow, or wait a few days for that address. | - | network | 2026-11-28 |
| INVITE_NOT_FOUND | 404 | Invitation not found | That invitation is not waiting any more. | Look at the list again. | - | network | 2026-12-17 |
| INVITE_NOT_MIGRATED | 503 | Invitations not ready | Invitations by e-mail arrive after the next update. Tell them your sign-in name yourself. | Try again after the update. | none ~ Tell support the code | network | 2026-12-17 |
| INVOICE_BAD_REQUEST | 400 | Invoice needs lines | The invoice needs at least one line. | Send the lines to invoice. | - | invoice | 2026-10-23 |
| INVOICE_HELD_BUYER | 200 | Bill is not a tax invoice yet | The sale is saved as a bill, not a tax invoice: over the limit the buyer must be named. | Name the buyer or add their tax number to issue the tax invoice. | - | chits | 2026-10-30 |
| INVOICE_HELD_HSN | 200 | Bill is not a tax invoice yet | The sale is saved as a bill, not a tax invoice: a line to a registered buyer has no HSN code. | Add the HSN code to the line, then issue the tax invoice. | - | chits | 2026-11-14 |
| INVOICE_HELD_RATE | 200 | Bill is not a tax invoice yet | The sale is saved as a bill, not a tax invoice: a line has a tax rate that is not in use on the bill's date. | Pick the rate that applies today, then issue the tax invoice. | - | chits | 2026-11-14 |
| INVOICE_INCOMPLETE | 422 | Invoice has no total | The invoice carries part of its money block but no total, so it was not sent. Nothing was saved. | Send it with its complete money block, or send the lines and let the server price them. | - | accounting | 2026-11-22 |
| INVOICE_INCREASE_REFUSED | 409 | Nothing to change | Nothing in this change moves the bill, so there is no note to issue. | Change a price or a quantity. | - | accounting | 2026-11-08 |
| INVOICE_LINE_ADDED | 409 | New line | A line that is not on the invoice is a new sale, not a change to this one. Raise a new invoice for it. | Raise a new invoice for the new line. | - | accounting | 2026-11-08 |
| INVOICE_MIXED_ROUND | 409 | One direction only | This change raises one line and lowers another. A note goes one way only, so make two changes: one that lowers, one that raises. | Send the lowering and the raising as two changes. | - | accounting | 2026-11-08 |
| INVOICE_MONEY_LOCKED | 409 | Already invoiced | This bill is already invoiced. A change in price needs a credit or debit note. Propose the change; the note is issued when the other side accepts. | Ask for a credit or debit note instead of changing the bill. | - | accounting | 2026-11-07 |
| INVOICE_NOTE_NO_RULE | 409 | No note for this country | This country has no ruling here for a raised price on an issued bill, so no note was issued. Raise a new invoice for the extra amount. | Raise a new invoice for the extra amount. | - | accounting | 2026-11-08 |
| INVOICE_NUMBER_NONE_FREE | 422 | No free invoice number | The next numbers of your invoice series are already on invoices you typed, so no number was given and nothing was posted. | Save it again, or type the invoice number yourself. | action:retry ~ Save it again | accounting | 2026-12-24 |
| IN_FLIGHT | 409 | Open chit on the connection | A chit is still open on this connection. | Settle it first, or disconnect and settle together. | - | network | 2026-10-23 |
| IN_USE | 409 | In use | Products still hold a value in this column. | Clear it on those products first, or keep the column. | - | schemas | 2026-10-22 |
| IS_CUSTOMER | 409 | Already a customer | They are a customer now, so there is no lead stage to move. | Nothing to do. | none ~ Nothing to do | crm | 2026-10-23 |
| ITEM_NOT_FOUND | 422 | Item not on the shelf | A line names an item this shop does not sell. | Check the item id or code. | - | tax | 2026-10-23 |
| JOB_CLIENT_NOT_YOURS | 403 | Not your client | This business is not one of your clients, or the link between you has ended. | Check the client on your practice list. | - | chits | 2026-11-17 |
| JOB_CLIENT_UNREACHABLE | 409 | Client not reachable | This client cannot be reached on ChitBridge right now, so the job was not opened. | Try again later. | - | chits | 2026-11-17 |
| JOB_NOT_OPEN | 404 | No job open | No job is open for this client and role. | Open the job first. | - | chits | 2026-11-17 |
| JOB_ROLE_NOT_GRANTED | 403 | No access for that role | This client has not given you the access that job needs. | Ask the client to give your firm that access. | - | chits | 2026-11-17 |
| KEY_CANNOT_DECIDE | 403 | A key cannot decide this | Only a signed-in person can decide this. | Sign in to the shop and do it there. | action:signin ~ Sign in as a person | integrations | 2026-10-23 |
| KEY_CANNOT_MANAGE_KEYS | 403 | A key cannot manage keys | A key cannot make or remove keys. Sign in as a person. | Sign in to the shop and do it there. | - | keys | 2026-10-22 |
| KEY_CANNOT_SEE_HOME | 403 | A key cannot see Home | Sign in to see the Home figures. | Open the app with your login, not a key. | - | facts | 2026-10-23 |
| KEY_CANNOT_SIGN_IN | 403 | Key cannot sign in | A counter key cannot be used to sign in. | Sign in with your own login. | - | signin | 2026-10-22 |
| KEY_NOT_FOUND | 404 | Key not found | There is no key with that id in this shop. | Refresh the list of keys. | - | keys | 2026-10-22 |
| KEY_NOT_SCOPED | 403 | Key not scoped | This key is not allowed to do that. | Use a key made for this, or sign in as a person. | - | auth | 2026-10-31 |
| KEY_REVOKED | 401 | Key revoked | This key was removed or is not known. | Make a new key and use that. | - | auth | 2026-10-31 |
| KEY_UNKNOWN | 401 | Key not recognised | This key is not recognised, or its connector is inactive. | Check the key, or issue a new one from the connector. | - | connectors | 2026-10-22 |
| KYB_BAD_REQUEST | 400 | Nothing to add | Say what the paper is called, or give its standard, and try again. | Type the name of the paper (for example Village NOC) and add it. | - | kyb | 2026-10-24 |
| KYB_REFUSED | varies | Refused | The Know your business page could not do that as asked. | Read the line shown, change what you sent and try again. | - | kyb | 2026-10-24 |
| LABEL_IS_PERIOD | 400 | Account label reads as a period | The account label names the account, such as ..1234. It is not the period. | Put the months in the period, and keep the label for the account. | action:fix-field ~ Put the months in the period | books | 2026-11-28 |
| LABEL_TOO_LONG | 400 | Account label too long | The account label can be at most 40 characters, such as ..1234. | Shorten the label and send it again. | action:fix-field ~ Shorten the label | books | 2026-11-17 |
| LAB_CHIT_LIVE_SHOP | 409 | Lab chit on a live shop | A practice chit cannot be sent from a live shop. | Send it from a practice shop, or make a real chit. | - | chits | 2026-10-23 |
| LAST_WAY_IN | 409 | Only way to sign in | This is your only way to sign in. Set a PIN first, then disconnect it. | Set a PIN first. | - | auth | 2026-11-22 |
| LAYOUT_INVALID | 400 | Statement layout not understood | The statement layout could not be kept, so the file was not kept. | Choose the bank again or map the columns, then keep the file. | action:fix-field ~ Map the columns | finance | 2026-12-17 |
| LEADS_NOT_MIGRATED | 503 | Leads not migrated | Lead stages are not set up here yet. | Try again after the next update. | none ~ Tell support the code | crm | 2026-10-22 |
| LEASE_COUNTER_BUSY | 503 | Invoice numbers busy | The invoice numbers are busy for a moment. Nothing was taken. | Try again in a few seconds. | - | till | 2026-11-13 |
| LEASE_NOT_FOR_COUNTRY | 409 | No block of numbers for this shop | This shop's invoice numbers are not issued by blocks, so no block was given. | Keep numbering invoices as the counter does today. | - | till | 2026-11-13 |
| LEASE_NOT_FOUND | 404 | Block not found | That block of invoice numbers is not one of this shop's. | Open the day close and pick a block from the list. | - | till | 2026-11-13 |
| LEASE_NOT_READY | 409 | Invoice blocks not switched on | Invoice number blocks are not switched on for this shop yet. | Ask support to switch them on. | - | till | 2026-11-13 |
| LEASE_NOT_YOUR_COUNTER | 403 | Not your counter | A counter can only ask for its own invoice numbers. | Ask from the counter that will print them. | - | till | 2026-11-13 |
| LEASE_NUMBER_NOT_IN_LEASE | 409 | Number not in the block | A number you named as unused is not in this block. | Check the number on the day close list. | - | till | 2026-11-13 |
| LEASE_NUMBER_WAS_USED | 409 | Number is on an invoice | That number is already on an invoice, so it cannot be called unused. | Name only numbers that were not printed. | - | till | 2026-11-13 |
| LEASE_REASON_INVALID | 400 | Reason not accepted | The reason must be void, unused or retired. | Pick one of the three and save again. | - | till | 2026-11-13 |
| LEASE_TILL_UNKNOWN | 404 | Counter not found | That counter is not one of this shop's counters, so no block was given. | Ask from a counter this shop has connected. | - | till | 2026-11-13 |
| LEASE_WANT_INVALID | 400 | Block size not accepted | Ask for a whole number of invoice numbers from 1 to 200, or leave it out for 50. | Change the number and ask again. | - | till | 2026-11-13 |
| LEDGER_OFF | 404 | Ledger switched off | This shop has not switched the ledger on. | The owner can switch it on. | action:ask-owner:owner ~ Ask the owner to switch it on | books | 2026-10-23 |
| LIMIT_INVALID | 400 | List size not valid | Limit must be a whole number from 1 to 100. | Send a whole number in that range. | action:fix-field ~ Send a whole number from 1 to 100 | books | 2026-11-17 |
| LINES_REQUIRED | 400 | Lines needed | Send at least one line with a quantity and a unit price. | Add the lines to evaluate and send again. | - | offers | 2026-10-23 |
| LINE_BELOW_DELIVERED | 409 | Below what was delivered | That would take the line below what has been delivered. | Record a negative delivery first. | - | chits | 2026-10-23 |
| LINE_DELIVERED | 409 | Line already delivered | That line has been delivered, so it cannot be changed this way. | Record a negative delivery to take it back. | - | chits | 2026-10-23 |
| LINE_UNIT_LOCKED | 409 | Unit locked | The unit cannot change once something has been delivered. | Leave the unit as it is. | - | chits | 2026-10-23 |
| LINK_CONFIRM_FAILED | 403 | Connection not confirmed | That connection could not be confirmed. Start again from Settings. | Start the connection again from Settings. | - | auth | 2026-11-22 |
| LINK_ENFORCED | 403 | Sign-in required by the business | Your business requires this sign-in. Ask the owner to change it. | Ask the owner. | - | auth | 2026-11-22 |
| LINK_EXISTS | 409 | Account already connected | That account is already connected here. | Use the connected account to sign in. | - | auth | 2026-11-22 |
| LINK_NOT_FOUND | 404 | No such connected account | There is no such connected account. | Open the list of connected accounts and pick one. | - | auth | 2026-11-22 |
| LOCKED | 409 | Locked | This column is one every catalogue keeps, so it cannot be changed that way. | Leave it as it is. | - | schemas | 2026-10-22 |
| LOGIN_FAILED | 400 | Sign-in failed | That sign-in code could not be used. | Ask your admin for a new code and try again. | - | signin | 2026-11-07 |
| LOGIN_FORMAT_INVALID | 400 | Sign-in name not in the right form | Type your sign-in as yourname@business. | Type your key, an @ sign and your business, then try again. | - | signin | 2026-11-07 |
| LOOKS_LIKE_EARLIER | 200 | Looks like an earlier entry | This looks like an earlier entry: the same day, accounts, amounts and party. It was posted; reverse it if it was a repeat. | Reverse the new entry if it was a repeat. | action:open-blocker ~ Open the earlier entry | accounting | 2026-11-20 |
| WAGES_STILL_OWED | 200 | Wages are still owed | Wages or super from an earlier pay entry are still owed. If this money pays them, use Pay staff, or the cost is counted twice. | If it pays them, use Pay staff on the Bank page's line instead. | none ~ Use Pay staff for this line | people | 2026-12-30 |
| LOOKS_LIKE_OPEN_BILL | 200 | A bill of this amount is still open | A supplier bill of the same amount is still open. If this is that bill, settle it against the bill, or the cost counts twice. | Settle the item against the open bill if it is that bill. | action:open-blocker ~ Open the bill | accounting | 2026-12-28 |
| MARKS_CURSOR_INVALID | 400 | Marks cursor not valid | That page marker is not from the last list. | Go to the next page from the last list, or start again. | action:fix-field ~ Start the list again | books | 2026-11-17 |
| MARKS_LIMIT_INVALID | 400 | Marks limit not valid | Marks limit must be a whole number from 0 to 5000. | Send a whole number in that range. | action:fix-field ~ Send a whole number from 0 to 5000 | books | 2026-11-17 |
| MARK_ADOPTER_UNKNOWN | 422 | Unknown review | We do not know that kind of review. | Open the screen again. | action:refresh ~ Open the screen again | accounting | 2026-11-15 |
| MARK_BULK_NOT_ALLOWED | 422 | One at a time | Mark one record at a time. | Mark the records one by one. | action:fix-field ~ Mark one at a time | accounting | 2026-11-15 |
| MARK_IDS_TOO_MANY | 422 | Too many records | Ask for 200 records at a time or fewer. | Ask for fewer records. | - | accounting | 2026-11-15 |
| MARK_KIND_UNKNOWN | 422 | Mark not known | Choose one of the marks shown. | Choose Checked, Query or On hold. | action:fix-field ~ Choose Checked, Query or On hold | accounting | 2026-11-15 |
| MARK_NOTE_TOO_LONG | 422 | Note too long | Keep the note to 1000 characters or fewer. | Shorten the note. | action:fix-field ~ Shorten the note | accounting | 2026-11-15 |
| MARK_NOT_ALLOWED | 403 | Not for you to mark | Only the auditor can mark an entry. You can read the marks and answer a query. | Ask your auditor to mark it. | action:ask-owner:firm ~ Ask your auditor to mark it | accounting | 2026-11-15 |
| MARK_NOT_SWITCHED_ON | 503 | Marks not switched on | Marking and queries are not switched on yet. | Try again later. | none ~ Tell support the code | accounting | 2026-11-15 |
| MARK_PERIOD_INVALID | 422 | Period not valid | Give the period as two dates, year-month-day. | Fix the two dates. | - | accounting | 2026-11-15 |
| MARK_REPLY_NOT_ALLOWED | 403 | Not for you to answer | Only the owner, the adviser and the auditor take part in a query. | Ask the owner to answer. | - | accounting | 2026-11-15 |
| MARK_SUBJECT_NOT_FOUND | 404 | Entry not found | We could not find that entry in these books. | Open the entry again. | action:refresh ~ Open the entry again | accounting | 2026-11-15 |
| MARK_THREAD_CLOSED | 409 | Query closed | This query is closed. The auditor can open it again by marking the entry. | Ask the auditor to open it again. | action:ask-owner:firm ~ Ask the auditor to open it | accounting | 2026-11-15 |
| MARK_THREAD_NOT_FOUND | 404 | Query not found | We could not find that question. | Open the list of queries again. | - | accounting | 2026-11-15 |
| MARK_WORDS_REQUIRED | 422 | Say what you ask | Write the question first. The owner will read it. | Write the question and send it. | action:fix-field ~ Write the question and send it | accounting | 2026-11-15 |
| MARK_WRITE_NOT_LISTED | 403 | Not open to an auditor | This part of the books is not open to an auditor. | Use the marks the screen offers. | - | accounting | 2026-11-15 |
| MAX_TASKS_OVER_ENTITY | 400 | Max tasks over entity | That is more tasks than the shop allows one person. | Raise the limit in Settings first, or give fewer. | - | actors | 2026-10-22 |
| MEMBERSHIP_SUSPENDED | 403 | Membership suspended | The network has suspended your membership, so you cannot send to it. | Ask the network to resume it, then send again. | - | network | 2026-10-24 |
| MESSAGE_FLAG_NOT_OPEN | 409 | No open note | This note cannot take a reply now. | Open the note again, or share it with your firm first. | - | rail | 2026-11-17 |
| MESSAGE_SUBJECT_UNKNOWN | 500 | Message subject unknown | We could not post that message. | Try again, or tell support. | - | rail | 2026-11-15 |
| MESSAGE_TOO_LONG | 413 | Message too long | That message is longer than one message can hold, so nothing was sent. | Shorten it, or attach it as a file. | action:fix-field ~ Shorten the message | rail | 2026-10-25 |
| MIGRATION | 409 | Not switched on yet | Unit and source arrive after the next update. Type, label and required still work. | Type, label and required still work; try again after the next update. | - | schemas | 2026-11-07 |
| MINT_FAILED | 500 | Could not make an id | We could not make an id for this business just now. | Try again in a moment. | - | network | 2026-10-23 |
| MINT_REFUSED | varies | Could not add | They could not be added. | Check the name and phone and try again. | action:fix-field ~ Check the name and phone | crm | 2026-10-23 |
| MISSING_FIELD | 422 | Field missing | A needed field was left out. | Fill in the field named and send it again. | action:fix-field ~ Fill in the field named | validate | 2026-10-22 |
| MKT_NOT_MIGRATED | varies | Who came back update pending | Who came back arrives after the next update. | Try again after the next update. | - | channels | 2026-10-22 |
| MONEY_AMOUNT_INVALID | 422 | Not a whole amount | An amount is not a valid number, so it was not read as zero and nothing was added. | Check the figure and send it again. | action:fix-field ~ Check the figure | accounting | 2026-11-21 |
| MONEY_CURRENCY_MISMATCH | 409 | Two different moneys | These amounts are in different moneys, so nothing was added together or saved. | Use one money for them, or total each money on its own; an amount is never converted. | action:fix-field ~ Use one money for them | money | 2026-11-13 |
| MONEY_CURRENCY_UNKNOWN | 422 | That money cannot be used | That currency cannot be used for a new bill, price or order. | If the currency was replaced, use the new one named in the message; old records stay readable. | action:fix-field ~ Use the new currency named | money | 2026-11-13 |
| MONEY_INPUT_UNREADABLE | 422 | Retired: a line could not be read | Retired: a figure that is not a number is now named on its own line. | Fix that line and send again. | - | chits | 2026-10-30 |
| MONEY_NOT_A_NUMBER | 422 | Not an amount | An amount in the books is not a number, so nothing was posted. | Type the amount as digits, for example 1250.50, and try again. | action:fix-field ~ Type the amount as digits | books | 2026-11-21 |
| MONEY_NOT_COMPUTED | 503 | The money could not be worked out | The money could not be worked out. | Try again; if it repeats, tell us. | - | chits | 2026-10-30 |
| MONEY_UNBALANCED | 409 | The money does not add up | The bill does not add up, so it was not sent. | If the bill total, taxable amount or round-off does not agree with the invoice, the bill was refused and cannot be let through; we have been told, so make the bill again and tell us if it repeats. If a step of the bill does not add up, check the bill, or the owner can let it through and say why. | - | chits | 2026-10-30 |
| MONTHS_INVALID | 400 | Months not valid | Months must be a whole number from 1 to 24. | Send a whole number in that range. | action:fix-field ~ Send a whole number from 1 to 24 | books | 2026-11-17 |
| MONTH_INVALID | 400 | Month not valid | The last month must be written as YYYY-MM. | Write it like 2026-11 and send it again. | action:fix-field ~ Write the month as YYYY-MM | books | 2026-11-17 |
| MOVE_IN_MINT_BUSY | 409 | Move in numbers busy | Nothing was imported. New contacts could not get their numbers. | Try the same file again. | action:retry ~ Try the file again | connect | 2026-11-27 |
| MOVE_IN_NOT_LOADED | 503 | File not loaded | This file did not load, so your books are incomplete until it does. | Try the same file again. | action:retry ~ Try the file again | connect | 2026-12-19 |
| MOVE_IN_OWNER_ONLY | 403 | Move in is the owner's | Your seat can check a client's move-in file, but only the owner can import it. Nothing was imported. | Send the owner the file, or ask them to import it. | - | connect | 2026-12-04 |
| MSG_ABOVE_CEILING | 409 | Messaging level too high | That folder can be kept internal or switched off, but not shared further than its default. | Pick a lower level. | - | folders | 2026-10-22 |
| MSG_FIXED | 409 | Messaging level fixed | This folder's messaging level cannot be changed. | Leave it as it is. | - | folders | 2026-10-22 |
| NAME_REQUIRED | 400 | Name needed | A business needs a name. | Send a name. | - | network | 2026-10-23 |
| NAME_THE_PERSON | 400 | Name the person | Say who is away. | Pick the person. | - | actors | 2026-10-22 |
| NEEDS_WHICH_ACCOUNT | 422 | Say which account | This bank payment names a supplier but no bill and no account, so nothing was posted. | Say what the payment was for, or pick the bill it settles, then send it again. | action:fix-field ~ Say what the payment was for | accounting | 2026-11-28 |
| NEEDS_WHICH_BILL | 422 | Confirm which bill | This payment is the same amount as an open bill of theirs, so nothing was posted until you say which it is. | Use that bill, mark it a new expense, or pick an account, then send again. | action:fix-field ~ Say which bill it settles | accounting | 2026-11-28 |
| NEED_AMOUNT | 400 | Amount needed | How much will they pay? | Type the amount promised. | action:fix-field ~ Type the amount | crm | 2026-12-26 |
| NEED_DAY | 400 | Day needed | Say when to follow up. | Pick a day. | action:fix-field ~ Pick a day | crm | 2026-10-23 |
| NETWORK_BAD_REQUEST | 400 | Network request not usable | What was sent to the network is missing something or cannot be used. | Read the sentence, fix it and try again. | - | network | 2026-10-23 |
| NETWORK_NAME_TAKEN | 409 | Network name taken | One of these names was taken while the network was being built. Nothing was created. | Try again. | - | network | 2026-10-23 |
| NETWORK_NOTHING_TO_CHANGE | 409 | Stores already up to date | Your stores already have every change. | Nothing to publish. | - | network-offers | 2026-10-23 |
| NETWORK_NOTHING_WAITING | 409 | Nothing waiting | Nothing is waiting to be published. | Publish a change first. | - | network-offers | 2026-10-23 |
| NETWORK_NOT_ADOPTED | 409 | Catalogue not sold here | This store does not sell that catalogue. | Join the network catalogue first. | - | network-offers | 2026-10-23 |
| NETWORK_ORDERS_OFF | 403 | Network orders off | Ordering across this network is not switched on here. | Order from the shop itself instead. | - | catalogue | 2026-10-22 |
| NETWORK_OWNER_ONLY | 403 | Owner only | Only the business owner can do this. | Sign in as the business itself. | - | network | 2026-10-23 |
| NETWORK_PRICE_MISSING | 409 | No brand price | The brand has no price for that product. | Ask the brand to suggest a price. | - | network-offers | 2026-10-23 |
| NETWORK_READ_FAILED | 503 | Network not read | We could not read who is in the network just now. Nothing was changed. | Try again in a minute. | - | network-membership | 2026-10-23 |
| NETWORK_REFUSED | 409 | Network step refused | The network cannot take that step as it stands. | Read the sentence shown and fix it. | - | network-offers | 2026-10-23 |
| NETWORK_REMOTE_NOT_YET | 409 | Business on another installation | That business is on another ChitBridge installation, and a connection across installations cannot be asked yet. Nothing was saved. | Add them as a supplier for now; connecting across installations is coming. | - | network | 2026-11-07 |
| NETWORK_REQUEST_INVALID | 400 | Network request not valid | That request is not valid: the sentence says what to change. | Fix what the sentence says and send again. | - | network-offers | 2026-10-23 |
| NETWORK_STORE_CLAIMED | 403 | Store taken over | This store has been taken over by its owner, so a new code cannot be issued. | You can open it only if its owner gives you access. | - | network | 2026-11-14 |
| NETWORK_TOO_LARGE | 413 | Drawing too large | The drawing is too big to save. | Take some of it out and save again. | - | network | 2026-10-23 |
| NET_KEY_TAKEN | 409 | Installation key already taken | That installation key is already in the member registry (hosted here, retired, or an active member), so it was not overwritten. Nothing was changed. | Pick a new key, or add --update to change an active member. | - | network | 2026-11-12 |
| NET_WRITE_DISABLED | 503 | Network editing is off | Network changes aren't available yet. | Try again later. | - | network | 2026-10-23 |
| NOTE_NUMBER_INVALID | 409 | Note number not allowed | The note number would not fit this country’s rule for a document number, so no note was issued. Tell us; the note prefix needs a change. | Tell us; we change the note prefix. | none ~ Tell support the code | accounting | 2026-11-08 |
| NOTHING_TO_DO | 400 | Nothing to do | Say who to add or remove. | Pick at least one customer. | action:fix-field ~ Pick at least one customer | crm | 2026-10-23 |
| NOTHING_TO_UPDATE | 400 | Nothing to update | Nothing was sent to change. | Fill in at least one field. | - | actors | 2026-10-23 |
| NOTHING_EARLIER | 409 | Nothing earlier | There is no earlier record of this paper, so nothing was changed. | Keep the record as it stands, or enter it again. | action:fix-field ~ Enter the paper again | compliance | 2026-12-26 |
| EARLIER_CHANGED | 409 | Paper changed | This paper has changed since you saw it, so nothing was changed. | Look at the paper again, then decide. | action:refresh ~ Look at it again | compliance | 2026-12-27 |
| PAPER_NOT_READ | 503 | Paper not read | The record could not be read just now, so nothing was changed. | Try again in a moment. | action:retry ~ Try again in a moment | compliance | 2026-12-27 |
| NOTIF_DISMISS_NOT_MIGRATED | 503 | Activity clearing update pending | The Activity clear-out arrives after the next update. Activity stays as it is. | Try again after the next update. | - | notifications | 2026-11-07 |
| NOTIF_NOTHING_TO_CLEAR | 400 | Nothing to clear | There is nothing chosen to clear. | Pick an item to clear, or choose clear all. | - | notifications | 2026-10-23 |
| NOTIF_SEEN_NOT_MIGRATED | 503 | Unread count update pending | The notification badge reset arrives after the next update. The badge stays as it is. | Try again after the next update. | - | notifications | 2026-11-07 |
| NOTIF_SEEN_UNREAD | varies | Unread count unavailable | The unread count could not be read just now, so every item is shown as new. | Open the bell again in a moment. | - | notifications | 2026-11-16 |
| NOT_ALLOWED | 403 | Not allowed | Only the two businesses on a connection, or the network above it, can do that. | Ask the other business or the network. | - | network | 2026-10-23 |
| NOT_ASSIGNEE | 403 | Not the assignee | Only the owner or the assignee can hand this on. | Ask the owner or the person it is assigned to. | action:ask-owner:owner ~ Ask the owner for access | crm | 2026-10-23 |
| NOT_A_BANK_ACCOUNT | 409 | Not a bank account | A bank reconciliation can only be kept on a bank account, not on cash or another ledger, so nothing was saved. | Pick one of the bank accounts. | action:fix-field ~ Pick one of the bank accounts | finance | 2026-11-22 |
| NOT_BOARD_READER | 403 | Not board reader | The test board is for builders. | Use your own incidents and requirements, or ask a builder. | - | testing | 2026-10-31 |
| NOT_BOARD_WRITER | 403 | Not board writer | Only the board’s own account can change the shared cases and records. | Ask the board’s owner, or record your result instead. | - | testing | 2026-10-22 |
| NOT_FOR_COUNTRY | varies | Not for your country | This is not offered for a shop in your country. | The message names what to use instead. | action:fix-field ~ Use what the message names | integrations | 2026-10-22 |
| NOT_FOUND | 404 | Not found | We could not find that. | Check the address or the name and try again. | action:refresh ~ Reload the list | api | 2026-10-22 |
| NOT_HOLDER_DONE | 403 | Not the holder | Only the owner or the person it is assigned to can mark this done. | Ask the owner or the person it is assigned to. | action:ask-owner:owner ~ Ask the owner for access | crm | 2026-11-18 |
| NOT_PAIRED | varies | Not paired | This counter is not linked to a shop yet, so the shop turns everything away. | Sign in on the counter to link it. | - | verdict | 2026-10-22 |
| NOT_PLATFORM | 403 | Platform only | Only the platform can do this, not a shop. | Pick one of the kinds listed. | - | keys | 2026-10-22 |
| NOT_PLATFORM_ROOT | 403 | Platform operator only | This is for the platform operator only. | Ask the platform operator. | - | platformroot | 2026-10-22 |
| NOT_THIS_NETWORK | 403 | Not this network | You are signed in at a store outside this network. | Sign in at this network's store to order. | - | catalogue | 2026-10-22 |
| NOT_WRITTEN | varies | Not written | A sign-in note could not be saved. Your sign-in is not affected. | Nothing to do. Tell support if it keeps happening. | - | signin-events | 2026-10-22 |
| NOT_YET | 409 | Not built yet | This connector is not built yet. | Use the File connector (CSV) or the Counter, and ask for it under Help. | - | integrations | 2026-10-22 |
| NOT_YET_FOR_COUNTRY | 409 | Not yet for your country | This connector is not ready for your country yet. | Use the File connector (CSV) or the Counter. | - | integrations | 2026-10-22 |
| NO_ACCOUNT | varies | No account | No account matched. You are only told that sign-in failed. | Check the login and try again. | - | signin | 2026-10-22 |
| NO_ACTOR | 401 | Not signed in as a business | Sign in as a business to use the network. | Sign in as the business itself. | - | network | 2026-10-23 |
| NO_BUYERS | varies | No buyers | Nobody who got an offer has bought yet. | Look again in a few days. | - | marketing-results | 2026-10-22 |
| NO_CONSENT | varies | No consent | They have not agreed to offers from you. | Ask for their consent first. | none ~ Ask for their consent first | marketing-results | 2026-10-22 |
| NO_CONSTITUTION | 503 | No rules in force | This installation has no active rules to govern a shop yet. | Tell the platform team. | - | governance | 2026-10-23 |
| NO_COUNTRY | 422 | No country set | This shop has no country set. | Set the country in Country setup. | link:/settings.html#/country ~ Finish the setup | assist | 2026-10-22 |
| NO_COUNTRY_PACK | 422 | Country not supported yet | We do not have the rules for this shop's country yet. | Tell us the country. We add countries one at a time. | action:fix-field ~ Tell us the country | country-setup | 2026-10-22 |
| NO_DEVICE | 400 | No device | This device did not say who it is. | Sign in again. | - | person-session | 2026-10-22 |
| NO_KEY | 401 | No key sent | No key was sent. | Send the connector key in the X-Bridge-Key header. | - | connectors | 2026-10-22 |
| NO_LINES | 400 | No lines sent | Send at least one line. | Add a line and send again. | - | tax | 2026-10-23 |
| NO_MATCHING_PRODUCTS | 404 | No matching products | None of those products is sold in this network. | Go back to the store and choose again. | - | catalogue | 2026-10-23 |
| NO_MONEY | 422 | No money set | This shop has not said which money its books are kept in. | Set the money in Country setup. | link:/settings.html#/country ~ Finish the setup | catalogue-view | 2026-10-22 |
| NO_NETWORK_KEY | 500 | No network key here | This installation holds no network root key, so it cannot sign for the network. | Set CB_NETWORK_ROOT_KEY on the master installation. | - | platform | 2026-10-25 |
| NO_OPERATOR | 409 | Network has no operator | This network has nobody to take the order just now. | Tell the store; try again later. | - | catalogue | 2026-10-23 |
| NO_PHONE | varies | No phone | This person has no phone number, so no offer was sent. | Add a phone number to their card. | action:fix-field ~ Add a phone number | crm-groups | 2026-10-22 |
| NO_PIN_SET | 400 | No PIN set | No PIN is set yet. | Set your PIN when you sign in. | - | actors | 2026-10-23 |
| NO_PLATFORM_ROOT | 404 | No platform operator | This installation has no platform operator set up. | Only the platform operator can use this. | - | platformroot | 2026-10-22 |
| NO_PRICE | 422 | No price for a line | A line has no price on the shelf and none was sent. | Set its price on the shelf, or send one. | - | tax | 2026-10-23 |
| NO_ROWS | 400 | No rows | There are no rows to import. | Choose a file with at least one lead. | action:fix-field ~ Choose a file with a lead | crm | 2026-10-23 |
| NO_SENDS | varies | No sends | No offer has been sent yet. | Send one from Groups. | - | marketing-results | 2026-10-22 |
| NO_SHOP | 403 | Not tied to a shop | This sign-in is not tied to a shop, so there is nothing to show or change. | Sign in again at the shop's page. | - | privacy | 2026-10-24 |
| NO_SHOP_COPY | varies | No shop copy | This counter has no copy of your products and prices yet. | Tap Read the shop. | - | verdict | 2026-10-22 |
| NO_STREAM_NAMED | 400 | No stream named | Pick at least one stream to hand over. | Choose who carries products, stock or orders, then save. | - | integrations | 2026-10-23 |
| NO_SUCH_NETWORK | 400/404 | No such network | There is no network store by that name. | Check the link you were given. | - | catalogue | 2026-10-22 |
| NO_TEMPLATE | varies | No template | Offers after 24 hours need an approved WhatsApp message. | Set one up in Channels. | - | marketing-results | 2026-10-22 |
| NO_TEXT | 400 | No message | The message is empty, so nothing was sent. | Type the message and send again. | action:fix-field ~ Type the message and send again | crm | 2026-10-23 |
| NO_TOKEN | varies | No token | WhatsApp is not connected, so nothing went out. | Ask the owner to connect WhatsApp in Channels. | - | marketing-results | 2026-10-22 |
| OFFER_CLASH | 409 | Offer clash | Another live offer already covers some of the same items. | Pause the other offer, or take those items out of this one. | - | offer-clash | 2026-10-22 |
| OFFER_ENDS_BEFORE_START | 400 | Offer ends before it starts | The offer would end before it starts. | Pick an end after the start. | - | network-offers | 2026-10-23 |
| OFFER_LIVE_UNCONFIRMED | 428 | Not confirmed | This offer is not live yet because you have not confirmed it. | Check what it does and who it is for, then confirm to make it live. | - | definitions | 2026-10-31 |
| OFFER_NOT_LIVE | 409 | Offer not live | Make the offer live before releasing it to your stores. | Make it live, then release. | - | network-offers | 2026-10-23 |
| OFFER_NOT_RELEASED | 409 | Offer never released | That offer was never released to your stores. | Release it first. | - | network-offers | 2026-10-23 |
| OFFER_UNKNOWN | 400 | Offer not known | That is not an offer. | Pick an offer from the list. | - | network-offers | 2026-10-23 |
| OFFLINE | varies | Offline | The shop cannot be reached. Bills are saved here and go when the line is back. | Check the internet. | - | verdict | 2026-10-22 |
| OK | varies | Ok | Not an error. It means this is allowed. | Nothing to do. | none | crm-groups | 2026-10-22 |
| OPENING_NOT_BALANCED | 422 | Opening balances out | The opening balances do not add up. Nothing was changed. | Add the owner equity or fix a line, then try again. | action:fix-field ~ Add owner equity or fix a line | books | 2026-11-17 |
| OPENING_YEAR_CARRIED | 422 | Opening carried forward | This year opens from the earlier year close, so its balances cannot be typed. | Change the earlier year, or enter them in the first year. | action:fix-field ~ Change the earlier year | books | 2026-11-17 |
| OPTED_OUT | 403 | Opted out | They asked not to be messaged on this channel. | Use another way, or leave them. | none ~ Use another way | crm | 2026-10-23 |
| ORDER_EMPTY | 400 | Order is empty | The order has nothing in it. | Add something to the cart and send it again. | - | catalogue | 2026-10-23 |
| ORDER_REJECTED | 409/422 | Order not accepted | The shop could not take this order as it is — the reason says which item. | Change that item and send the order again. | - | catalogue | 2026-10-23 |
| ORDER_WITHDRAWN | 409 | Order closed | The order was cancelled or turned down, so it cannot be changed or agreed. | Send a new order. | - | rail | 2026-12-26 |
| ORIGIN_NOT_ALLOWED | 403 | Origin not allowed | This address is not allowed to call the service. | Use the shop app, or ask us to allow your address. | - | platform | 2026-10-22 |
| OTP_EXPIRED | 400/429 | Otp expired | That code has expired. | Ask for a new code. | - | iddoc-verify | 2026-10-22 |
| OTP_LOCKED | 400/429 | Otp locked | Too many wrong codes were typed. | Ask for a new code. | - | iddoc-verify | 2026-10-22 |
| OTP_REQUIRED | 400 | Code needed | Enter the code your admin shared with you. | Type the code and sign in again. | - | signin | 2026-11-07 |
| OTP_WRONG | 400 | Wrong code | That code is not right. | Check the code and type it again; the message says how many tries are left. | - | otp | 2026-10-23 |
| OUTSIDE_MONTH_BEING_WORKED | varies | Different month | This entry is dated outside the month you are working in. | Check the date, or go on if it is right. | action:fix-field ~ Check the date | network | 2026-11-15 |
| OVERDUE | varies | Overdue bill | They have an overdue bill and were not chosen for this send. | Tick them in the list to include them. | action:fix-field ~ Tick them to include them | crm-groups | 2026-12-04 |
| OVER_LIMIT | 409 | Over the credit limit | This sale would take the customer past their credit limit. | Ask the owner to allow it, or take a payment first. | - | chits | 2026-10-23 |
| OWNER_ONLY | 403 | Owner only | Only the owner can do this. | Ask the owner of the shop to do it. | action:ask-owner:owner ~ Ask the owner for access | people | 2026-10-22 |
| GENERAL_NOT_LEAD | 403 | Not for this seat | Only the owner or a manager of the firm can make a rule for all clients. Nothing was changed. | Ask the owner or a manager of the firm. | action:ask-owner:owner ~ Ask the owner for access | finance | 2026-12-27 |
| RULES_MAY_NOT_POST | 403 | Posting not allowed | Your access does not let rules post. Nothing was posted. | Ask the owner for posting access. | action:ask-owner:owner ~ Ask the owner for access | finance | 2026-12-27 |
| PAY_DETAILS_SEAT | 403 | Pay details are private | Only the owner and your own bookkeeper can see or change what a person is paid. | Ask the owner of the shop to do it. | action:ask-owner:owner ~ Ask the owner for access | people | 2026-12-22 |
| PAY_TFN_REFUSED | 400 | Tax file number not kept | Do not enter a tax file number here. Tick "declaration held" instead: the number stays in your own records. | Remove the number and save again. | none ~ Remove the number | people | 2026-12-22 |
| PAY_DETAILS_INVALID | 400 | Pay detail not accepted | One of the pay details is not in a form we can keep. Nothing was saved. | Check the value named and save again. | none ~ Check the value | people | 2026-12-22 |
| PAY_DETAILS_UNAVAILABLE | 409 | Pay details not ready | Pay details cannot be saved yet. They will be available shortly. | Try again later. | none ~ Try again later | people | 2026-12-22 |
| AU_PAYG_INPUT_MISSING | 200 | An answer is needed | An answer the tax rules ask for is missing, so this person was not worked out. | Say it in their pay details and try again. | none ~ Add the answer | people | 2026-12-22 |
| AU_PAYG_NOT_COVERED | 200 | Pay not covered yet | This kind of pay is not in the tax rows yet, so it was not guessed. | Work this one out by hand. | none ~ Work it out by hand | people | 2026-12-22 |
| AU_PAYG_NO_SCHEDULE_FOR_DATE | 200 | No tax rows for this date | The tax rows we hold do not cover this pay date, so nothing was worked out. | Check the pay date. | none ~ Check the pay date | people | 2026-12-22 |
| AU_PAYG_WHM_BAND_GAP | 200 | Pay in a gap of the rows | This pay falls in a gap in the working holiday maker rows, so it was not guessed. | Work this one out by hand. | none ~ Work it out by hand | people | 2026-12-22 |
| AU_PAYG_WHM_UNREGISTERED | 200 | Not registered for working holiday makers | This shop is not registered to employ working holiday makers, so their pay was not worked out. | Say Yes in the shop settings once registered. | none ~ Check the settings | people | 2026-12-22 |
| AU_PAYG_AMOUNT | 200 | Amount not usable | An amount sent to the tax rows is not a whole number of cents, so nothing was worked out. | Check the amounts. | none ~ Check the amounts | people | 2026-12-22 |
| AU_PAYG_CURRENCY | 200 | Currency not usable | The tax rows work in Australian dollars only, so this pay was not worked out. | Check the shop currency. | none ~ Check the currency | people | 2026-12-22 |
| PAY_CALC_DOOR_OFF | 409 | Pay is not worked out here | Working out pay is switched off for this shop. Nothing was worked out. | Ask the owner to switch it on when it is offered. | none ~ Try again later | people | 2026-12-22 |
| PAYROLL_SUITE_OFF | 409 | Payroll is switched off | Payroll is switched off for this shop. Nothing was read. | Ask the owner to switch it on when it is offered. | none ~ Try again later | people | 2026-12-23 |
| ATTENDANCE_WEEK_PAID | 409 | Week already paid | A week named on this pay run is already on another pay run. Nothing was posted. | Reverse that run first, or leave the week out. | none ~ Check the weeks | people | 2026-12-23 |
| ATTENDANCE_WEEK_NOT_APPROVED | 409 | Week not approved | A week named on this pay run is not approved any more. Nothing was posted. | Approve the week again, or leave it out. | none ~ Check the weeks | people | 2026-12-23 |
| PAY_CALC_PACK_DRAFT | 409 | Pay rules not ready | The rules for working out pay in this country pack are still a draft, so pay is not worked out here yet. | Try again when the rules are released. | none ~ Try again later | people | 2026-12-22 |
| PAY_CALC_NO_RULES | 409 | No pay rules | This shop reads rules that hold no pay figures, so pay is not worked out here. | Check the shop books setup. | none ~ Try again later | people | 2026-12-22 |
| PAY_CALC_INPUT_INVALID | 400 | Pay run not accepted | Something in the pay run is not in a form we can use. Nothing was worked out. | Check the pay date and each line, then send again. | none ~ Check the pay run | people | 2026-12-22 |
| PAY_CALC_INPUT_MISSING | 200 | Hours needed | Hours are needed for hourly pay. This person was not worked out. | Add the hours for this person. | none ~ Add the hours | people | 2026-12-22 |
| PAY_CALC_NO_PAY_DETAILS | 200 | No pay details | This person has no pay details saved yet, so their pay was not worked out. | Save their pay details first. | none ~ Save pay details | people | 2026-12-22 |
| PAY_CALC_BEFORE_START | 200 | Before start date | The pay date is before this person started, so their pay was not worked out. | Check the pay date and the start date. | none ~ Check the dates | people | 2026-12-22 |
| PAY_CALC_SUPER_BASE | 200 | Pay above the super limit | This pay is above the limit under which super is worked out here, so it was not guessed. | Work this one out by hand. | none ~ Work it out by hand | people | 2026-12-22 |
| PAY_RUN_CHANGED | 409 | Pay changed | The pay changed since you worked this run out (a rate, an hours week or the people). Nothing was posted. Work the run out again and check the new figures. | Work the run out again, then post it. | none ~ Work it out again | people | 2026-12-23 |
| PAY_RUN_NOT_WORKED | 409 | Pay not worked out | One or more people could not have their pay worked out, so nothing was posted. Work the run out again and fix the lines that say why. | Fix the lines that say why, then work the run out again. | none ~ Work it out again | people | 2026-12-23 |
| PAY_CALC_FACTS_CONFLICT | 200 | Pay facts disagree | The facts on file for this person disagree, so their pay was not worked out. | Fix their pay details and try again. | none ~ Fix pay details | people | 2026-12-22 |
| PACK_NO_FILE | 409 | Pack has no file | This pack has no file to download. | Build it again, download it, then confirm. | action:open-blocker ~ Open the pack | books | 2026-10-22 |
| PAGE_UNKNOWN | 400 | Unknown chit page | That chit page is not one this server knows. | Use a page from the list, or none. | - | chits | 2026-10-23 |
| PAIR_CODE_UNKNOWN | 404 | Pairing code not known | That code is wrong or has expired. | Ask ChitBridge for a new code. | - | till | 2026-10-23 |
| PAIR_TOO_MANY_TRIES | 429 | Too many wrong codes | Too many wrong codes were tried. | Wait a minute, then ask for a new code. | - | till | 2026-10-23 |
| PARENT_NOT_FOUND | 404 | Network not found | We could not find that network. | Check its handle and try again. | - | network | 2026-10-23 |
| PARTY_CONTACT_NOT_YOURS | 403 | Their contact, not yours | That is their own ChitBridge business, so their phone and e-mail are theirs to change. | Ask them to change it on their side. | none ~ Ask them to change it | relationships | 2026-10-25 |
| PARTY_ON_RAIL | 422 | Send it instead | This customer is connected to you on ChitBridge, so the invoice is sent to them, not typed in. | Send the invoice to them, so they get it as a bill and both books agree. | action:fix-field ~ Send the invoice to them | books | 2026-12-05 |
| PARTY_STATE_MISSING | 422 | Choose the state | We do not know this customer's state, so we cannot tell whether the tax is CGST and SGST or IGST. | Choose the customer's state and save the invoice again; it is kept on the customer, so you are asked once. | action:fix-field ~ Choose the customer's state | books | 2026-12-11 |
| PAYMENT_ABOVE_QUOTE | 422 | DEPRECATED 2026-10-29 (FIN-53): Above the quoted amount | Retired: money above what a bill owes is now asked as an advance. | Nothing to do; an old client reading this code should ask the 409's warnings instead. | - | chits | 2026-10-23 |
| PAYMENT_TENDER_ON_BILL | 422 | The tender is on the bill | This bill carries its own payment, so it cannot be marked paid here. | Record money received later at the counter, against the bill. | - | chits | 2026-10-23 |
| PENETRATION_STORE_MISSING | 503 | Reach figures not ready | Penetration figures arrive after the next update. No penetration figures are shown meanwhile. | Try again after the next update. | - | assist | 2026-11-07 |
| PERIOD_LOCKED | 409 | Month locked | That month is locked. | Use a date in an open month, or ask the owner to unlock it. | action:ask-owner:owner ~ Ask the owner for access | books | 2026-10-22 |
| PERIOD_NEEDED | 400 | Statement dates needed | Say which days the statement starts and ends, as YYYY-MM-DD. | Fill both dates, the end not before the start. | action:fix-field ~ Fill both dates | books | 2026-11-17 |
| PERIOD_NOT_ENDED | 422 | Period not ended | That period has not ended yet, so it cannot be closed. | Close it once its last day has passed. | none ~ Close after the last day | books | 2026-11-17 |
| PERIOD_RETURN_OPEN | 422 | Tax period not closed | A tax period of that year has not been closed yet. | Close each period named under Tax close, then close the year. | link:/accounts.html#gstclose ~ Open the tax close | books | 2026-10-30 |
| PERIOD_UNKNOWN | 400 | Period not known | Pick week, month so far, quarter or year to date. | Choose one of those four. | action:fix-field ~ Choose one of those four | books | 2026-11-17 |
| COMPARE_UNKNOWN | 400 | Comparison not known | Pick nothing, month before, same time last year, 12-month trend, 12 months side by side or 4 quarters side by side. | Choose one of those six. | action:fix-field ~ Choose one of those six | books | 2026-12-07 |
| BY_ONE_YEAR | 400 | Columns need one financial year | Month and quarter columns show one financial year at a time. Pick dates inside one year. | Pick dates inside one financial year. | action:fix-field ~ Pick dates inside one year | books | 2026-12-10 |
| PHONE_DELIVERY_NOT_CONFIGURED | varies | Phone delivery not configured | Codes cannot be sent to a mobile number yet, so nothing was changed. | Try again when text messages are set up. | - | iddoc-verify | 2026-10-22 |
| PIN | varies | Pin | Not an error. PIN is the postcode label used in India. | Nothing to do. | - | country | 2026-10-22 |
| PIN_ACTORS_ONLY | 400 | Only a person can change a PIN | Only a person with their own login can change a PIN. | Sign in as that person. | - | actors | 2026-10-23 |
| PIN_ALREADY_SET | 409 | PIN already set | This person already has a PIN, so it cannot be set again this way. | Change it with the current PIN, or ask the owner to reset it. | - | signin | 2026-11-21 |
| PIN_INCORRECT | 400 | Current PIN is wrong | The current PIN is not right. | Try again with your current PIN. | - | actors | 2026-10-23 |
| PIN_LOCKED | 400 | PIN is locked | Your PIN is locked after too many wrong tries. | Ask your owner to reset it. | - | actors | 2026-11-06 |
| NO_PIN | 409 | No lock PIN yet | There is no lock PIN yet. Set one in Settings, Security. | Set a lock PIN in Settings, Security. | - | screen-lock | 2026-12-11 |
| PIN_HELD | 409 | Lock PIN already set | A lock PIN is already set. Change it with your current PIN. | Use Change PIN with your current PIN. | - | screen-lock | 2026-12-11 |
| PIN_WRONG | 400 | Lock PIN is wrong | That PIN is not right. | Type the lock PIN again; the tries left are said. | - | screen-lock | 2026-12-11 |
| PIN_REQUIRED | 400 | PIN needed | Enter your 4 digit PIN to sign in. | Type your PIN and sign in again. | - | signin | 2026-11-07 |
| PLATFORM_BOUND | varies | Set by the platform | The platform sets this for every shop. | It cannot be changed here. | - | entities | 2026-10-22 |
| POLICY_NOT_VALID | 400 | Policy not known | The policy must be opt_in or opt_out. | Pick one of the two. | - | network-offers | 2026-10-23 |
| POPULATION_BOUNDARY | 409 | Test and live cannot mix | A test business cannot trade with a real one. | Use a test counterparty. | action:fix-field ~ Use a test business | rail | 2026-10-22 |
| POSTED_NOT_ACCEPTED | varies | Posted but not accepted | This bank line is in the books but nobody has accepted it against the statement yet. | Accept it on the bank reconciliation page, or leave it to carry over. | link:/accounts.html#bank ~ Open the Bank page | books | 2026-11-14 |
| PREVIEW_TOTAL_DIFFERS | 409 | The total changed | The total changed since it was prepared. Nothing was posted. | Open the action again. | action:refresh ~ Open the action again | network | 2026-11-14 |
| PRICE_DECIMALS | 400 | Price has too many decimals | That price has more decimal places than its money allows, so nothing was saved. | Enter the price with the decimals the money uses (two for rupees); a price already stored is not asked again unless it changes. | action:fix-field ~ Use the decimals the money uses | money | 2026-11-14 |
| PRICE_MOVED | 409 | Prices have moved | Some items in this draft changed in the catalogue after the draft was made. Nothing was sent. | Use the new prices, or send it as drafted when only a price moved. | - | chits | 2026-11-14 |
| PRICING_KIND_UNKNOWN | 400 | Pricing structure not known | A line names a pricing structure we do not know. The kinds are fixed, tiered and range. | Use fixed, tiered or range, or send the line without a structure to use the list price. | - | pricing | 2026-11-13 |
| PRIVACY_NOT_MIGRATED | 503 | Privacy not set up | Privacy requests cannot be recorded yet, so do not message that customer; write the request down and record it after the update. | Try again after the next update. | none ~ Tell support the code | crm | 2026-11-07 |
| PRODUCT_BAD_REQUEST | 400 | The catalogue needs something else | The catalogue could not take that request, and the sentence says why. | Read the sentence shown, fix it and try again. | - | products | 2026-10-23 |
| PRODUCT_CLASH | 409 | Clashes with the catalogue | That clashes with how this catalogue is set up. | Read the sentence shown, fix it and try again. | - | products | 2026-10-23 |
| PRODUCT_FILE_UNREADABLE | 400 | File could not be read | That file could not be read. | Save it again as a spreadsheet or a CSV and upload it again. | - | products | 2026-10-23 |
| PRODUCT_IMPORT_BLOCKED | 409 | The file has problems | The file has rows that must be fixed first, so nothing was imported. | Fix the rows listed and upload the file again. | - | products | 2026-10-23 |
| PRODUCT_INVALID | 400 | Product refused | The catalogue refused that product, and the sentence says why. | Fix what the sentence says and try again. | - | products | 2026-10-23 |
| PRODUCT_NOT_READY | 503 | Not set up on this system yet | This is not set up on this system yet. | Try again later. If it stays, tell us. | - | products | 2026-10-23 |
| PRODUCT_NO_DEFINITION | 500 | No catalogue definition | Your catalogue has no definition to add columns to. | Set up the catalogue first, then try again. | - | products | 2026-10-23 |
| PRODUCT_REFUSED | varies | Refused by a catalogue rule | A rule of the catalogue refused that, and the sentence says why. | Fix what the sentence says and try again. | - | products | 2026-10-23 |
| PRODUCT_TOO_LARGE | 413 | Too large for this door | What you sent is too big for this door. | Send less at a time: split the file, or use a smaller picture. | - | products | 2026-10-23 |
| PROPOSAL_BAD | 400 | Proposal not usable | That proposal could not be used: a line, a price, a quantity or the terms were not in a form we can take. | Read the sentence shown, fix it and try again. | - | rail | 2026-10-25 |
| PROPOSAL_CLOSED | 409 | Proposal already decided | That proposal is already decided, so it cannot be decided again. | Look at the newest round. | - | rail | 2026-10-25 |
| PROPOSAL_DOMESTIC | 409 | Not an RFQ | Quotation rounds are for deals with a business on another installation, or a chit made as a request for a quote. | Change this chit directly, or ask for a quote when you compose it. | - | rail | 2026-10-25 |
| PROPOSAL_NOT_FOUND | 404 | No such proposal | There is no such proposal on this chit. | Open the chit again and pick one of its rounds. | - | rail | 2026-10-25 |
| PROPOSAL_NOT_SETUP | 503 | Proposals not set up | Proposals are not set up on this installation yet. | Ask the operator to apply the update. | - | rail | 2026-10-25 |
| PROPOSAL_NOT_YOURS | 403 | Your own proposal | You cannot decide this proposal. Wait for the other side. | Wait for the other side. | - | rail | 2026-10-25 |
| PROPOSAL_NO_COUNTERPARTY | 409 | Nobody to propose to | This chit has no other party, so there is nothing to propose. | Change it directly. | - | rail | 2026-10-25 |
| PROPOSAL_SEVERAL_SUPPLIERS | 409 | Several suppliers | This order went to several suppliers. A price or a change is agreed with one supplier. | Send that supplier an order of its own. | - | rail | 2026-12-26 |
| PROPOSAL_STALE | 409 | Proposal out of date | A newer round has replaced this one, or the lines or the invoice changed since it was proposed, so it cannot be accepted as it stands. | Look at the newest round, or ask for a new one. | - | rail | 2026-10-25 |
| PROVIDER_OFF | 404 | Provider sign-in is off | Signing in with an outside account is not switched on here. | Use your code or PIN. | - | auth | 2026-11-17 |
| PROVIDER_UNKNOWN | 404 | Unknown provider | That sign-in provider does not exist. | Use your code or PIN. | - | auth | 2026-11-17 |
| PURPOSE_FIXED | 400 | Offers only | A message to a group is an offer, so it needs their consent for offers. | Send only to people who agreed to offers. | action:fix-field ~ Send only to those who agreed | crm | 2026-10-23 |
| QTY_OK | varies | Qty ok | Not an error. Every quantity looked right. | Nothing to do. | - | line-guard | 2026-10-22 |
| QUICK_KEY_CHANGED | 409 | Group changed | Someone changed this group since you opened it. | Open the group again and make your change again. | - | quick-keys | 2026-10-23 |
| QUICK_KEY_INVALID | 400 | Quick key not valid | A group needs a name, and a key needs a product. | Fill in what is missing and try again. | - | quick-keys | 2026-10-23 |
| QUICK_KEY_SESSION_ONLY | 403 | Quick keys need a person | Quick-key groups are managed by a signed-in person, not by a key. | Sign in as the owner or a manager to change them. | - | quick-keys | 2026-10-23 |
| RATE_LIMITED | 429 | Slow down | Too many requests came in a short time. | Wait the seconds shown, then try again. | action:retry-after ~ Try again in {n} s | server | 2026-10-31 |
| RCM_INPUT_UNREADABLE | 422 | Reverse charge not understood | A reverse-charge answer on this bill could not be read, so this was not made. Nothing was saved. | Say true or false, or name the category on the line (gta, legal ...), then try again. | action:fix-field ~ Answer reverse charge on the line | accounting | 2026-11-22 |
| READ_ONLY | 403 | View only | Your access is view-only. | Ask the owner for edit access. | - | books | 2026-10-23 |
| REAUTH_FAILED | 401 | Could not confirm it is you | We could not confirm it is you. Check your PIN or code and try again. | Check your PIN or code. | - | auth | 2026-11-22 |
| RECEIPT_DATE_AHEAD | 400 | Receipt dated ahead | A goods receipt is dated a day that has not come yet on your calendar, so nothing was put on the shelf. | Date the receipt today or earlier and send it again. | - | chits | 2026-11-22 |
| RECEIPT_DATE_UNREADABLE | 400 | Expiry date not readable | The expiry on a goods-in line is not a real date, so the goods were not put on the shelf. | Write the date as year-month-day, for example 2027-03-12, and send it again. | - | chits | 2026-11-21 |
| RECEIPT_ITEM_UNKNOWN | 400 | Not one of your products | A goods-in line names a product that is not in your catalogue, so nothing was put on the shelf. | Add the product to the catalogue first, then receive it. | - | chits | 2026-11-21 |
| RECEIPT_LOT_EXPIRED | 400 | Lot already expired | A goods-in line carries a lot whose expiry date has passed, so it is not taken into stock. | Check the date on the pack; expired goods are returned or written off, not received. | - | chits | 2026-11-21 |
| RECEIPT_LOT_REQUIRED | 400 | Batch needed | A goods-in line is for a product kept by batch and names no batch, so nothing was put on the shelf. | Type the batch number printed on the pack and send it again. | - | chits | 2026-11-21 |
| RECEIPT_LOT_UNREADABLE | 400 | Batch not readable | The batch on a goods-in line cannot be read (up to 20 printed characters), so nothing was put on the shelf. | Type the batch as printed on the pack and send it again. | - | chits | 2026-11-21 |
| REFUND_ABOVE_SALE | 422 | Refund above the sale | The sale has already been paid back up to its amount, or this refund would take it past. | Refund no more than what is still refundable on that sale. | action:fix-field ~ Lower the refund | finance | 2026-12-13 |
| REFUND_SALE_CREDITED | 422 | Sale already credited | The sale already has a credit note, so a bank refund would return the same revenue and tax twice. | Pay the customer back with a payment against the credit, not a second return. | action:fix-field ~ Use a payment | books | 2026-12-23 |
| CREDIT_NOTE_NOT_OPEN | 422 | Credit note not open here | A credit note on a typed invoice is not open for a pack that splits tax over several heads. | Send the credit note through the chit instead. | action:fix-field ~ Use the chit credit note | books | 2026-12-23 |
| CREDIT_NOTE_CASH_HELD | 422 | Credit note held on the cash basis | How a credit note counts on the cash basis was not confirmed yet, so nothing was posted. | Wait for the cash-basis rule, or ask your adviser to record it by hand. | action:fix-field ~ Ask your adviser | books | 2026-12-23 |
| REFUND_NEEDS_SALE | 422 | Refund names no sale | A refund paid to a customer from the bank must say which sale it is for. | Choose the sale this refund is for, or credit the customer's account with a credit note. | action:fix-field ~ Choose the sale | finance | 2026-12-13 |
| SALE_NEEDS_KIND | 422 | Sale kind missing | Money from a customer recorded as a sale must say what kind of sale it is, so its tax is right. | Say what kind of sale this is, for example 18% tax or no tax. | action:fix-field ~ Say the sale kind | finance | 2026-12-19 |
| REFUND_TENDER_MISMATCH | 409 | Refund by another tender | This refund goes back by a different tender than the bill was paid with. | Refund by the tender the bill was paid with, or ask the owner or a manager to approve it with a reason. | - | chits | 2026-11-21 |
| REFUSED | varies | Refused | That could not be done as asked. | Read the line shown, change what you sent and try again. | - | crm | 2026-10-23 |
| REGION_STORE_MISSING | 503 | Regions not ready | Regional scatter arrives after the next update. No regional figures are shown meanwhile. | Try again after the next update. | - | assist | 2026-11-07 |
| REGISTRATION_EXPIRED | 401 | Registration took too long | That took too long. | Sign in with your e-mail and you come back to this step. | - | entities | 2027-01-01 |
| REGISTRATION_FINISHED | 409 | Registration already finished | This registration is already finished. | Sign in with your e-mail. | - | entities | 2027-01-01 |
| REGISTRATION_UNFINISHED | 409 | Registration not finished | This registration is not finished yet. | Finish the last step of registering. | - | entities | 2027-01-01 |
| REG_KIND_NOT_OFFERED | 400 | Registration kind not offered | That kind of tax registration is not offered in your country. | Pick one of the kinds listed. | - | policy | 2026-10-23 |
| REL_EXISTS | 409 | Already on your list | They are already on your list. | Open the list to find them. | - | relationships | 2026-10-23 |
| REL_ID_BUSY | 409 | Could not make an id | We could not give them an id just now. | Try once more. | - | relationships | 2026-10-23 |
| REL_NAME_REFUSED | 400 | Name not accepted | That name could not be used to add them. | Type a plain name, not an email, and try again. | - | relationships | 2026-10-23 |
| REL_NEED_PARTY | 400 | Say who to add | Say who to add: a ChitBridge User ID or email, or a name. | Type a User ID, an email or a name and try again. | - | relationships | 2026-10-23 |
| REL_NOTHING_TO_UPDATE | 400 | Nothing to change | You sent nothing to change. | Send at least one field to change. | - | relationships | 2026-10-23 |
| REL_NOT_ON_YOUR_LIST | 404 | Not on your supplier list | That business is not on your supplier list, so its catalogue is not shown. | Add them as a supplier first. | - | relationships | 2026-10-30 |
| REL_NOT_YOURS | 403 | Not yours to rename | That is their own business name, so you cannot change it. | Use your own name for them instead. | - | relationships | 2026-10-23 |
| REL_NO_BUSINESS | 404 | No such business | We could not find a business with that User ID, bridge ID or email. | Check what you typed, or add them by name instead. | - | relationships | 2026-10-23 |
| REL_PARTY_CONFLICT | 409 | Party details not set up | The party details are not set up here yet. | Try again after the next update. | - | relationships | 2026-10-23 |
| REL_PARTY_INVALID | 400 | Party detail not accepted | One of the party details was not accepted. | Read the line shown, correct it and try again. | - | relationships | 2026-10-23 |
| REL_SELF | 400 | Cannot add yourself | You cannot add your own business to your list. | Choose another business. | - | relationships | 2026-10-23 |
| REOPEN_REASON_REQUIRED | 422 | Say why you are re-opening | The sign-off was not re-opened, because the reason is too short or too long. | Type the reason and press Re-open again. | action:fix-field ~ Type the reason | finance | 2026-11-29 |
| REPEAT_BAD_REQUEST | 400 | Repeat needs an answer | Repeat supply needs one more answer before it can do that. | Read the question shown and answer it. | - | repeat-supply | 2026-10-23 |
| REPEAT_ENDED | 422 | Agreement ended | This agreement has ended. | Start a new agreement from a bill. | - | repeat-supply | 2026-10-23 |
| REPEAT_NOT_CUSTOMER | 422 | Customer only | Only the customer this agreement is with may do that. | Ask the customer to do it. | - | repeat-supply | 2026-10-23 |
| REPEAT_NOT_DUE | 422 | Run not due | The next run is not due yet. | Try again on or after the next run date. | - | repeat-supply | 2026-10-23 |
| REPEAT_NOT_MIGRATED | 503 | Repeat not migrated | Repeat supply arrives after the next update. | Try again after the next update. | - | repeat-supply | 2026-10-22 |
| REPEAT_NOT_SELLER | 422 | Seller only | Only the shop that made this agreement may do that. | Ask the shop that made it. | - | repeat-supply | 2026-10-23 |
| REPEAT_REASON_NEEDED | 422 | A reason is needed | Say why, so the other side can read it. | Write the reason and try again. | - | repeat-supply | 2026-10-23 |
| REPEAT_REFUSED | 422 | Repeat refused | Repeat supply refused that, and the sentence says why. | Fix what the sentence says and try again. | - | repeat-supply | 2026-10-23 |
| REPEAT_WRONG_STATE | 422 | Not at that step | This agreement is not at a step where that can be done. | Open the agreement to see what can be done now. | - | repeat-supply | 2026-10-23 |
| REQUEST_NOT_READABLE | 400/415 | Request not readable | What was sent could not be read. It is cut off or is in a form this address does not accept. | Send it again as plain JSON. | action:fix-field ~ Send it again | server | 2026-12-06 |
| REQUEST_TIMEOUT | 503 | Request timeout | That took too long, so it was stopped. | Try again in a moment. | - | limits | 2026-10-22 |
| REQUIRED | 409 | Required | Your catalogue requires this column. | Make it optional first, then remove it. | - | schemas | 2026-10-22 |
| RESERVED_KEY | 422 | That key is reserved | That name is kept for re-opening a sign-off, so the mark was not saved. | Use the statement line's own key. | action:fix-field ~ Use the statement line's own name | finance | 2026-11-29 |
| RETENTION_TOO_LONG | 400 | Kept too long | A chit cannot be kept for more than a hundred years. | Choose an earlier expiry date. | - | chits | 2026-11-12 |
| RETURN_FROM_RAIL | 422 | Return comes from bills | Your return is made from your bills, not from these books. | Use the GST page. | action:fix-field ~ Use the GST page | books | 2026-10-23 |
| RETURN_PERIOD_NEEDS_BALANCE_MONTH | 422 | Balance month needed | A six-monthly return ends in your balance-date month, and that month is not stored yet. Nothing was closed. | Choose monthly or two-monthly under Country setup, or wait for the balance month to be asked. | link:/settings.html#/country ~ Finish the setup | books | 2026-12-03 |
| RETURN_PERIOD_UNKNOWN | 422 | Return period not offered | That is not one of your return periods, so nothing was read for it. | Pick a period from the list. | none ~ Pick a period from the list | books | 2026-12-03 |
| ROLLUP_PENDING | varies | Being prepared | This client's figures are being prepared and will show soon. | Check again in a few minutes. | - | books-grants | 2026-12-03 |
| ROLLUP_REFRESHING | varies | Figures are old | These figures are from an earlier day and are being refreshed. | Wait for the refresh, or check the date shown. | - | books-grants | 2026-12-03 |
| ROLLUP_STALE | varies | Figures are from earlier | These figures are from earlier today or yesterday; the date is shown. | Nothing to do; they refresh by themselves. | - | books-grants | 2026-12-03 |
| ROOT_HANDLE_NEEDED | varies | Network name needed | Set your User ID, or choose a network name, before building. | Set it in your profile, or send a network name. | - | network-build-run | 2026-10-22 |
| ROOT_HANDLE_TAKEN | varies | Network name taken | That network name is already taken. | Choose another network name. | - | network-build-run | 2026-10-22 |
| ROOT_HANDLE_UNUSABLE | varies | Network name unusable | Your User ID cannot be a network name. | Change your User ID in Settings first. | - | network-build-run | 2026-10-22 |
| SAID_NO | 403 | Said no | They said no to this. | Leave them be, unless they say yes later. | none ~ Leave them be | crm | 2026-10-23 |
| SCHEMA_COLUMN_NOT_NAMED | 400 | Column not named | Name the column you want to remove. | Pick a column from the list and try again. | - | schemas | 2026-10-23 |
| SCHEMA_NOTHING_TO_ORDER | 400 | Nothing to order | None of those columns are in your catalogue. | Reload the page and try again. | - | schemas | 2026-10-23 |
| SCHEMA_UNKNOWN_CHANNEL | 400 | Unknown channel | The channel must be ERP, IoT or AI. | Pick one of those. | - | schemas | 2026-10-23 |
| SCHEMA_UNKNOWN_SOURCE | 400 | Unknown source | A value can come from the system, the customer, a computation or ChitBridge. | Pick one of those. | - | schemas | 2026-10-23 |
| SCHEMA_UNKNOWN_TYPE | 400 | Unknown column type | A column is text, number, choice or date. | Pick one of those. | - | schemas | 2026-10-23 |
| SEARCH_PLACE_UNKNOWN | 404 | Place not searchable | We do not deal with that installation, so there is nothing to search there. | Pick a place from the list. | - | network | 2026-10-25 |
| SEARCH_TOO_LONG | 400 | Search too long | The search can be at most 60 characters. | Shorten the search and try again. | action:fix-field ~ Shorten the search | books | 2026-11-17 |
| SEARCH_TOO_SHORT | 400 | Search too short | Enter at least 2 characters to search. | Type a little more of the name. | - | network | 2026-10-25 |
| SEAT_CUT_FAILED | 500 | Answer not cut | We could not hide what your access does not allow, so nothing was shown. | Try again; if it stays, tell the person who runs this server. | - | security | 2026-12-02 |
| SELF | 400 | Cannot connect to itself | A business cannot connect to itself. | Choose another business. | - | network | 2026-10-23 |
| SENDING | varies | Sending | Not an error. Bills are on their way to the shop. | Wait a few seconds. | - | verdict | 2026-10-22 |
| SERVER_BUSY | 503 | Server busy | ChitBridge is very busy right now. Nothing was saved. | Wait a couple of seconds, then send it again. | none ~ Tell support the code | limits | 2026-11-08 |
| SERVER_OWNED | 400 | Pictures come from Media | Pictures and video are added from the product's Media, not by editing the product. | Open the product's Media to add or remove them. | action:fix-field ~ Open the product's Media | products | 2026-10-23 |
| SERVICE_ALREADY_PAUSED | 409 | Already paused | This request is already paused by you. End that pause before starting another. | End the open pause first. | - | service | 2026-11-08 |
| SERVICE_NOT_MIGRATED | 503 | Service clock not migrated | The service clock arrives after the next update. Nothing was started. | Try again after the next update. | - | service | 2026-11-08 |
| SERVICE_NOT_TRACKED | 404 | Not tracked yet | This request has no service clock yet. Start the clock first. | Start the service clock, then try again. | - | service | 2026-11-08 |
| SERVICE_OWN_CLAIM | 409 | Your own claim | You raised this pause. The other party is the one who accepts or rejects it. | Wait for the other party to answer. | - | service | 2026-11-08 |
| SERVICE_PAUSE_ENDED | 409 | Pause already ended | That pause is already ended and its end time cannot be moved. | Start a new pause if the clock must stop again. | - | service | 2026-11-08 |
| SESSION_CHECK_FAILED | 500 | Sign-in not checked | We could not check your sign-in just now. This is our fault, not your login. | Try again in a moment. If it keeps happening, tell us the request id. | none ~ Tell support the code | auth | 2026-12-06 |
| SESSION_EXPIRED | 401 | Session expired | Your sign-in has ended. | Sign in again. | - | person-session | 2026-10-22 |
| SESSION_NOT_LISTED | 503 | Session not listed | We could not sign you in just now. | Try again in a minute. | - | identity-auth | 2026-10-22 |
| SESSION_ONLY | 403 | Sign in as a person | Network offers are managed by a signed-in person. | Sign in as a person, not with a key. | - | network-offers | 2026-10-23 |
| SESSION_UPGRADE | varies | Session upgrade | Your sign-in is out of date. | Sign in again. | - | auth | 2026-10-22 |
| SHOP_CLOSED | 403 | Shop closed | This shop is closed and is not taking orders just now. | Try again when the shop opens. | - | catalogue | 2026-10-23 |
| SHOP_REFUSING | varies | Shop refusing | The shop is turning these bills away. They are kept on this counter. | Tap See what is wrong. | - | verdict | 2026-10-22 |
| SIGNIN_PROVIDER_NOT_ACCEPTED | 403 | Sign-in method not accepted | This business does not accept that way to sign in. Use your mobile number or e-mail and the code we send you. | Use your code. | - | auth | 2026-11-22 |
| SIGNIN_REFUSED | 400 | Sign-in refused | That sign-in didn't work. Check the details and try again. | Check the details and try again. | - | signin | 2026-10-22 |
| SIGNIN_UNAVAILABLE | 503 | Sign-in could not finish | Sign-in could not finish. Start again from the sign-in page. | Try again in a moment. | - | auth | 2026-11-22 |
| SIGN_IN | 403 | Sign in | CRM opens only for a signed-in person, not for a key. | Sign in with your own login. | - | crm | 2026-10-22 |
| SIGN_IN_FIRST | 401/409 | Sign in first | Sign in at the store to order. | Sign in with your phone or email, then order again. | - | catalogue | 2026-10-22 |
| SIGN_IN_FOR_BOOKS_GRANT | 403 | Sign in as the owner | Sign in as the owner to change who can read your books. | A counter or device key cannot give or end access. | - | network | 2026-11-14 |
| SIGN_IN_FOR_FLAGS | 403 | Sign in as a person | Sign in to work on your notes and bookmarks. | A counter or device key has none. | - | accounting | 2026-11-17 |
| SIGN_IN_FOR_LEDGER | 403 | Sign in as a person | Sign in as a person to use the ledger. | A counter or device key cannot use the ledger. | action:signin ~ Sign in as a person | books | 2026-10-23 |
| SIGN_IN_FOR_MARKS | 403 | Sign in as a person | Sign in as a person to work on marks. | A counter or device key cannot mark. | - | accounting | 2026-11-15 |
| SIM_FEEDBACK_MESSAGE_MISSING | 400 | Feedback message missing | The feedback has no message in it. | Write what you thought, then send. | - | simulator | 2026-10-24 |
| SIM_FEEDBACK_RATING_NOT_WHOLE | 400 | Rating not whole | The rating is not a whole number of stars. | Pick the stars again, then send. | - | simulator | 2026-11-05 |
| SIM_LEAD_FIELDS_MISSING | 400 | Name or e-mail missing | A name and a valid e-mail are needed to start the tour. | Type your name and an e-mail address, then try again. | - | simulator | 2026-10-24 |
| SORT_NOT_ALLOWED | 422 | Not an order of the list | Sort the list by health, name, oldest query, return due or access end. | Pick one of those orders. | action:fix-field ~ Pick one of those orders | books-grants | 2026-12-03 |
| SOURCE_STORE_MISSING | 503 | Source authoring not ready | Source authoring arrives after the next update. Nothing was saved. | Try again after the next update. | - | assist | 2026-11-07 |
| SRA_NOT_MIGRATED | 503 | Acceptance not switched on | Acceptance is not switched on yet. | Try again after the next update. | - | governance | 2026-10-22 |
| SSO_CANCELLED | 400 | Sign-in cancelled | You stopped the sign-in at the provider. | Start again, or use your code or PIN. | - | auth | 2026-11-17 |
| SSO_EMAIL_UNVERIFIED | 403 | Provider e-mail not confirmed | The provider has not confirmed that e-mail address, so nobody was signed in. Sign in with your mobile number or e-mail and the code we send you. | Use your code. | - | auth | 2026-11-22 |
| SSO_HANDOFF | 401 | Sign-in already finished or expired | That sign-in already finished or took too long. Start again from the sign-in page. | Start again from the sign-in page. | - | auth | 2026-11-22 |
| SSO_MANY | 409 | Connected to more than one account | That sign-in is connected to more than one account. Sign in with your mobile number or e-mail and the code we send you. | Use your code. | - | auth | 2026-11-22 |
| SSO_MIXUP | 400 | Wrong sign-in provider | The answer came from a different provider than the one you started with. | Start again and pick one provider. | - | auth | 2026-11-17 |
| SSO_NOT_LINKED | 403 | No account connected to that sign-in | No account here is connected to that sign-in. Sign in with your mobile number or e-mail and the code we send you. | Sign in with your code, then connect it in Settings. | - | auth | 2026-11-22 |
| SSO_STATE | 400 | Sign-in expired | That sign-in took too long or was already used. | Start again from the sign-in page. | - | auth | 2026-11-17 |
| SSO_TOKEN | 401 | Sign-in not accepted | The provider answer could not be trusted, so nobody was signed in. | Start again. If it keeps happening, use your code or PIN. | - | auth | 2026-11-17 |
| PAY_RUN_ADVANCE_LEDGER | 409 | Which advance ledger | Some money already paid is now an advance and the staff advance ledger for it is not clear. | Add or choose a staff advance ledger. | action:fix-field ~ Choose the ledger | people | 2026-12-31 |
| PAY_RUN_ADVANCE_RECOVERED | 409 | Advance already got back | Money has come back on the advance ledger since this advance was entered, and the books cannot tell whose. | Reverse those entries first, do this again, then enter them again. | none ~ Reverse the recovery first | people | 2026-12-31 |
| PAY_RUN_ADVANCE_WITH_PAYMENT | 409 | Goes back with its payment | This advance came from money paid on a pay run and goes back only with that payment. | Reverse the payment instead. | none ~ Reverse the payment | people | 2026-12-31 |
| PAY_RUN_HAS_MONEY | 409 | Money was paid on this run | Money was paid on this pay run, so it is not reversed on its own. | Redo the run, or take it back from Pay. | none ~ Redo the run | people | 2026-12-31 |
| PAY_RUN_NOT_SWITCHED_ON | 409 | Not switched on yet | Keeping who was paid on a run is not switched on for this shop yet. | Try again after the next update. | none ~ Try later | people | 2026-12-31 |
| PAY_RUN_REPLACED | 409 | Run already redone | This pay run was already redone, so nothing was posted. | Open the run again. | none ~ Open the run again | people | 2026-12-31 |
| PAY_RUN_UNNAMED_MONEY | 409 | Say who was paid first | Money was paid on this run without saying who it paid. | Say who it paid, then redo the run. | none ~ Say who was paid | people | 2026-12-31 |
| STAFF_PAYMENT_ABOVE_PAYMENT | 409 | More than the payment | The people add up to more than is left of that payment. | Lower the amounts. | action:fix-field ~ Lower the amount | people | 2026-12-31 |
| STAFF_PAYMENT_ABOVE_RUN_OWED | 409 | More than the run owes them | One amount is more than the pay run still owes that person. | Lower that amount. | action:fix-field ~ Lower the amount | people | 2026-12-31 |
| STAFF_PAYMENT_PERSON_NOT_LINKED | 409 | Not linked to a person | That line of the pay run is known by name alone, so no money can be put against it. | Take the run back and enter it again with the person chosen. | none ~ Enter the run again | people | 2026-12-31 |
| STAFF_PAYMENT_PERSON_NOT_ON_RUN | 409 | Not on that run | That person is not on that pay run. | Choose a person on the run. | action:fix-field ~ Choose the person | people | 2026-12-31 |
| ABOVE_PAYMENT | 422 | People add up to too much | The people add up to more than the payment. | Lower the amounts. | action:fix-field ~ Lower the amount | people | 2026-12-31 |
| AMOUNT_INVALID | 422 | Amount needed | A person on this list has no amount above nothing. | Enter each amount. | action:fix-field ~ Enter the amount | people | 2026-12-31 |
| PEOPLE_MISSING | 422 | Say who was paid | The list of who was paid is empty. | Add each person and amount. | action:fix-field ~ Add the people | people | 2026-12-31 |
| PERSON_MISSING | 422 | Name the person | A row of the list names nobody. | Choose the person. | action:fix-field ~ Choose the person | people | 2026-12-31 |
| PERSON_TWICE | 422 | Same person twice | The same person is on the list twice. | Keep one row for each person. | action:fix-field ~ Remove the row | people | 2026-12-31 |
| RUN_MISSING | 422 | Which pay run | The pay run these people are on was not said. | Choose the pay run. | action:fix-field ~ Choose the run | people | 2026-12-31 |
| STAFF_PAYMENT_ABOVE_OWED | 409 | More than is owed | The amount paid is more than the wages or super still owed on that day, so nothing was posted. | Pay no more than is owed. | action:fix-field ~ Lower the amount | people | 2026-12-21 |
| STAFF_PAYMENT_NEEDS_PART | 409 | Confirm a part payment | This pays less than the wages or super still owed, so nothing was posted until you say it is a part payment. | Confirm the part payment, or enter the full amount owed. | action:fix-field ~ Confirm part payment | people | 2026-12-21 |
| STAFF_PAYMENT_NOT_APPLICABLE | 409 | No payroll ledger | This shop has no wages or super ledger to pay off, so nothing was posted. | Record the pay run first. | action:fix-field ~ Record the pay run | people | 2026-12-21 |
| STAFF_PAYMENT_NOTHING_OWED | 409 | Nothing owed | No wages or super are owed on that day, so nothing was posted. | Check the pay run and the date. | action:fix-field ~ Check the date | people | 2026-12-21 |
| STALE_FOLLOWUP | 409 | Follow-ups moved meanwhile | Someone has moved these follow-ups since the hand-over, so nothing was put back. | Look at the list again, then undo what is still yours to undo. | action:refresh ~ Look at the list again | crm | 2026-11-19 |
| STANDARD_UNKNOWN | 422 | Standard not known | That standard or document is not one we know, so nothing was recorded. | Check the names against your readiness list and send it again. | - | rail | 2026-11-22 |
| STATEMENT_ALREADY_SIGNED | 409 | Statement already signed off | This statement was already signed off against the same books figure, so nothing was saved. | If the books have changed since, open the Bank page again and sign off the new figures. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-11-22 |
| STATEMENT_ID_INVALID | 400 | Statement not recognised | That statement could not be found, so nothing was posted. | Keep the statement again from the Bank page, then post its lines. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-17 |
| STATEMENT_NOT_FOUND | 404 | Statement not found | That statement is not one of this business's kept statements, so nothing was posted. | Keep the statement again from the Bank page, then post its lines. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-17 |
| STATEMENT_TIMEOUT | 503 | Took too long | This took too long and was stopped. | Try again; if it keeps happening, tell us. | none ~ Tell support the code | platform | 2026-10-22 |
| STOCK_SHORT | 409 | Not enough on the shelf | This bill takes more of a product than the shelf shows, and your shop refuses a sale below zero. | Lower the quantity, or enter the goods you received first; the owner can allow selling below zero in Settings. | - | chits | 2026-11-22 |
| STORAGE_FULL | varies | Storage full | This counter is nearly out of space, so new bills may not save. | Free up space on this device now. | - | verdict | 2026-10-22 |
| STORES_NOT_MIGRATED | 503 | Shop list not ready | Stores arrive after the next update. Nothing was changed. | Ask your administrator to finish the update. | - | capture | 2026-11-07 |
| STORE_MISMATCH | 409 | Another store is open | This page is open on another store than the one you are working in. Nothing was saved. Open the store again. | Open the store again. | - | network | 2026-11-14 |
| STREAM_OWNER_UNKNOWN | 422 | Not a connector of this shop | That is not a connector of this shop. | Pick a connector from the list, or leave the stream unowned. | - | integrations | 2026-11-12 |
| SUBMISSION_REJECTED | 422/503 | Form not accepted | The form could not be sent as it is — the reason says what to fix. | Fix what it names and send it again; if it says try again, wait a minute. | - | catalogue | 2026-10-23 |
| SUPPLIER_EXISTS | 409 | Already a supplier | That business is already in your supplier list. | Open Suppliers to find them. | - | relationships | 2026-10-25 |
| SUPPLIER_ID_BUSY | 409 | Could not give an id | We could not give that supplier an id just now. | Try once more. | - | relationships | 2026-10-25 |
| SUPPLIER_INVALID | 400 | Supplier details not valid | Something about the supplier you typed is missing or not valid. | Read the line shown, change it and try again. | - | relationships | 2026-10-25 |
| SUPPLIER_NOT_YOURS | 403 | Their name, not yours | That is their own business name, so it cannot be changed from here. | Use "your name for them" (nickname) instead. | - | relationships | 2026-10-25 |
| SUPPLIER_SELLS_ONLY_HERE | 409 | Sells only on their own ChitBridge | That business sells only on its own ChitBridge, so it cannot be your supplier from here. | Ask them to sell outside, or find another supplier. | - | ctp | 2026-10-25 |
| SUPPLIES_NOT_MIGRATED | 503 | Supplies not switched on | Supplies arrive after the next update. Supplies cannot be recorded or listed yet. | Ask the operator to run the update, then try again. | - | supplies | 2026-11-07 |
| SUPPLY_BILL_DIFFERS | 409 | Bill already recorded | This bill number is already recorded for that supplier with different lines. | Record a correction, or use a new bill number. | - | supplies | 2026-10-31 |
| SUPPLY_INVALID | 400 | Supply not accepted | This supply, purchase or use could not be recorded as sent. | Read the sentence shown, fix it and send it again. | - | supplies | 2026-10-24 |
| SUPPLY_KIND_UNKNOWN | 422 | Supply kind not known | A line on this bill names a kind of sale your tax rules do not have. | Pick one of the kinds the message lists, and send the bill again. | action:fix-field ~ Pick a kind from the list | chits | 2026-11-16 |
| SUPPORT_NOT_TAKEN | 502 | Report not delivered | Your report did not reach the shop. | Contact the shop another way for now. | - | catalogue | 2026-10-23 |
| SUSPENSE_HAS_CLEARS | 409 | Part already cleared | Part of this has been cleared out of Suspense. Clear or reverse the clearing first, then reverse this. | Reverse the clearing journal, then reverse the parked entry. | action:open-blocker ~ Open the clearing journal | books | 2026-11-29 |
| SUSPENSE_NOT_NIL | 409 | Suspense not nil | The suspense account must be nil before the year can close. | Clear the difference in the opening balances. | link:/accounts.html#opening ~ Open the opening balances | books | 2026-10-22 |
| SWITCHED_OFF | 400/404 | Switched off | This person is switched off. | Switch them on first. | - | actors | 2026-10-22 |
| TARGET_ACTOR_NOT_ACTIVE | 400 | Colleague cannot take tasks | That colleague cannot take tasks right now. | Pick someone who is active. | - | actors | 2026-10-23 |
| TARGET_ACTOR_REQUIRED | 400 | Colleague needed | Say which colleague gets the tasks. | Pick a colleague. | - | actors | 2026-10-23 |
| TARGET_CANNOT_HOLD | 400 | Cannot hold this work | That person cannot take this work, so it stayed where it was. | Pick someone who can edit and is on shift. | action:fix-field ~ Pick someone on shift who can edit | chits | 2026-11-18 |
| TASKS_TO_ROUTE | 400 | Tasks to route | This person still has open tasks. | Send them to the pool or to a colleague first. | - | actors | 2026-10-22 |
| TAX_DEREGISTER_UNCONFIRMED | 409 | Taking the shop off its tax needs a confirm | This takes the shop off its tax: from now on every invoice carries no tax, and an open till keeps the old answer until it next refreshes. | Confirm it in Settings → Country setup, or leave the tax answer as it is. | - | country-setup | 2026-11-09 |
| TAX_FAILED | 500 | Tax could not be worked out | We could not work out the tax just now. | Try again in a moment. If it keeps happening, tell us the request id. | - | tax | 2026-10-22 |
| TAX_ID_BAD | varies | Tax number not accepted | That tax number is not accepted for your country. | Check the number and try again. | action:fix-field ~ Check the number and try again | profile | 2026-10-22 |
| TAX_INPUT_COMPOSITION | 422 | Input tax not open on the composition scheme | This shop is on the composition scheme and claims no input tax, so a journal cannot debit an input tax ledger. Nothing was posted. | Put the tax into the cost ledger, then post the entry again. | none ~ Put the tax into the cost | accounting | 2026-12-26 |
| TAX_LEDGER_UNREGISTERED | 422 | Tax ledger not open to this shop | This shop is not registered for tax, so a journal cannot be written to a tax ledger. Nothing was posted. | Register the shop in Settings, then post the entry, or use a ledger that is not a tax ledger. | link:/settings.html#/country ~ Finish the setup | accounting | 2026-12-05 |
| TAX_NOTE_LINE_UNTAXED | 422 | No tax on the bill line | A line carried no tax on its bill, so this note can't be made here yet. Nothing was saved. | Do not set a rate: that gives back tax that was never charged. If the bill was made at the counter, return it there. | - | accounting | 2026-12-26 |
| TAX_LINE_UNAVAILABLE | 422 | Tax not set on a line | A line has no tax answer, so this was not made. Nothing was saved. | Set the line's tax, or mark it zero with the reason, then try again. | - | accounting | 2026-11-21 |
| TAX_NOT_CHARGEABLE | 422 | Tax not chargeable | This shop is not allowed to charge tax, so a bill carrying tax was not taken. | Issue a bill of supply with no tax and send it again. | - | chits | 2026-11-21 |
| TAX_RATE_NOT_IN_PACK | 422 | Tax rate not allowed | A line is at a tax rate that is not one of this country's, so nothing was sent. | Correct the rate on that line, to one the answer lists, then send again. | - | chits | 2026-11-22 |
| TAX_REGISTRATION_UNKNOWN | 409 | Registration not said yet | Nobody has said whether this business is registered for its tax, so this waits. | Answer it in Settings → Country setup: yes with the number, or no. | link:/settings.html#/country ~ Finish the setup | till | 2026-11-05 |
| TAX_SHELF_UNREADABLE | 503 | Tax not checked | The shop’s tax details could not be read, so this was not made. Nothing was saved. | Try again in a moment; if it repeats, tell us. | - | accounting | 2026-11-21 |
| TAX_RATE_STARTS_LATER | 409 | No tax rate for today | An item has no tax rate for today, so this was not made. Nothing was saved. | The shop sets today’s rate in Setup, Taxes. | - | accounting | 2026-12-26 |
| TENDER_SUM_MISMATCH | 422 | Payments do not match the bill | The payments taken do not add up to the bill, so it was not saved. Take the payments again, or put the rest On credit. | Check the amounts taken and send the bill again. | - | counter | 2026-11-21 |
| TERMS_REQUIRED | 400 | Terms not accepted | Accept the terms to finish. | Tick the box and finish. | - | entities | 2027-01-01 |
| TERMS_NOT_MIGRATED | 503 | Terms update pending | Terms arrive after the next update. | Try again after the update. | none ~ Tell support the code | books | 2026-10-22 |
| TESTING_BAD_REQUEST | 400 | The test board needs something else | The test board could not take that, and the sentence says why. | Read the sentence shown, fix it and try again. | - | testing | 2026-10-23 |
| TESTING_NOT_DEPLOYED | 500 | Test data missing on this server | The test cases or records are not on this server yet. | Tell us: the server needs to be deployed again. | - | testing | 2026-10-23 |
| TESTING_NOT_SIGNED_IN | 401 | Not signed in to the test board | Sign in to use the test board. | Sign in, then try again. | - | testing | 2026-10-23 |
| TESTING_NOT_STORED | 500 | Screenshot not stored | The screenshot could not be kept. | Try again. If it keeps happening, tell us. | - | testing | 2026-10-23 |
| TESTING_REFUSED | 422 | The test board did not record that | The test board understood that but cannot record it as it is, and the sentence says why. | Read the sentence shown, fix it and try again. | - | testing | 2026-10-23 |
| TILL_BAD_REQUEST | 400 | Counter request not valid | The counter sent something that is missing or not right. | Check what was entered and try again. | - | till | 2026-10-23 |
| TILL_CLAIM_MISMATCH | 400 | Bill from another phone | This bill was made on another phone. | Send it from the phone that made it. | - | holder | 2026-10-23 |
| TILL_NOT_FOR_SEAT | 403 | Seat keeps the books, not the till | This seat keeps the books and does not ring sales. Ask the owner to add you as counter staff to use the till. | Ask the owner to add you as counter staff. | - | till | 2026-11-28 |
| TILL_NO_COUNTER | 403 | Key holds no counter | This key is not holding a counter. | Open the counter on this PC first. | - | till | 2026-10-23 |
| TILL_NO_TAX_SCHEME | 409 | Shop charges no tax | This shop charges no tax, so no rate is needed. | If that is wrong, check the registration in Country setup. | - | till | 2026-10-24 |
| TILL_RATE_OWNER_ONLY | 403 | Owner or manager sets the rate | Only the owner or a manager can set a tax rate. | Ask them to set it once; the sale goes on. | - | till | 2026-10-24 |
| TILL_RECHECK_UNAVAILABLE | 503 | Prices could not be checked | The prices could not be checked just now. Nothing was changed; the bill uses the prices on screen. | Finish the bill, or check again in a moment. | - | till | 2026-11-08 |
| TILL_REFUSED | varies | Counter request refused | ChitBridge could not do that. | Read the sentence beside it, then try again. | - | till | 2026-10-23 |
| TILL_SCREEN_ONLY | 403 | Shop screens only | Only a shop screen can be changed from the counter. | Pick one of the paired screens. | - | till | 2026-10-23 |
| TILL_SEND_REFUSED | 403 | Counter bill not sent | That counter bill could not be sent as it is. | The counter keeps it; send the rest. | - | chits | 2026-10-23 |
| TILL_SERIES_COLLISION | 409 | Bill number already used | Another counter already used that bill number. | The bill stays on this counter, unsent; it is given its own number next time. | - | chits | 2026-10-23 |
| TILL_SIGN_IN_FIRST | 403 | Sign in first | Sign in as the shop to do this. | Sign in, then try again. | - | till | 2026-10-23 |
| TOKEN_EXPIRED | 401 | Token expired | Your sign-in has run out. | Sign in again. | - | auth | 2026-10-31 |
| TOKEN_INVALID | 401 | Token invalid | Your sign-in is no longer valid. | Sign in again. | - | auth | 2026-10-22 |
| TOKEN_MISSING | 401 | Token missing | You are not signed in. | Sign in, then try again. | - | auth | 2026-10-31 |
| TOO_LONG | 400 | Message too long | The message is too long. | Shorten it and send again. | action:fix-field ~ Shorten it and send again | crm | 2026-10-23 |
| TOO_MANY | 400 | Too many | That is too many at a time. | Send fewer, or make a smaller group. | action:fix-field ~ Send fewer at a time | crm | 2026-10-23 |
| TOO_MANY_GROUPS | 400 | Too many groups | A customer can be in at most 20 groups. | Take them out of one group first. | action:fix-field ~ Take them out of a group | crm | 2026-10-23 |
| TOO_MANY_TO_SELECT | 422 | Too many to select | Too many to select at once. Narrow the search. | Narrow the search, then select all again. | action:fix-field ~ Narrow the search | books | 2026-12-04 |
| UNCLAIMED | 409 | Not claimed yet | That business has not claimed its place yet, so it cannot say yes. | Ask it to claim its place first. | - | network | 2026-10-23 |
| UNDO_APPROVAL_HELD | 409 | Waiting for approval | One of these entries has a reversal waiting for approval, so nothing was undone. | Settle the waiting approval first, then undo the statement. | action:open-blocker ~ Open the waiting approval | finance | 2026-12-17 |
| UNDO_ENTRY_FROM_CHIT | 409 | Entry came from a bill | One of these entries came from a bill sent to the other side, so nothing was undone. | Reverse it from the bill, then undo the statement. | action:open-blocker ~ Open the bill | finance | 2026-12-17 |
| UNDO_ENTRY_SETTLED | 409 | Entry already paid | One of these entries has been paid or settled since, so nothing was undone. | Take back the payment first, then undo the statement. | action:open-blocker ~ Open the payment | finance | 2026-12-17 |
| UNDO_LIST_CHANGED | 409 | List has changed | The entries of this statement changed since you looked, so nothing was undone. | Open the statement again and check the list. | action:open-blocker ~ Open the statement again | finance | 2026-12-17 |
| UNDO_LIST_NEEDED | 422 | List needed | Say which entries to undo, so nothing was undone. | Open the statement and send the list you saw. | action:fix-field ~ Check the list | finance | 2026-12-17 |
| UNDO_MONTH_SIGNED | 409 | Month signed off | One of these entries falls in a month that is signed off or locked, so nothing was undone. | Re-open the sign-off from the Bank page, then undo the statement. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-17 |
| UNDO_NOTHING_LEFT | 409 | Nothing left to undo | Nothing of this statement is left to undo. It was already undone. | Check the day book. | link:/accounts.html#bank ~ Open the Bank page | finance | 2026-12-17 |
| UNDO_REASON_REQUIRED | 422 | Reason needed | Say in a few words why you are undoing this, so nothing was undone. | Write the reason. | action:fix-field ~ Write the reason | finance | 2026-12-17 |
| UNDO_REVERSAL_FAILED | 409 | Could not reverse an entry | One entry could not be reversed, so none of them were. | Read the message, fix that entry, then try again. | none ~ Tell support the code | finance | 2026-12-17 |
| UNKNOWN_FIELD | 400 | Field not known here | Not saved: that detail cannot be changed here. Check the name and try again. | Leave that detail out and save again. | action:fix-field ~ Leave that detail out | relationships | 2026-10-24 |
| USER_ID_ENTITY_ONLY | 403 | User ID is the business’s | A User ID belongs to the business, not to a person. | You sign in as key@business; that cannot be changed here. | - | entities | 2026-10-22 |
| USER_ID_IMMUTABLE | 409 | User ID cannot change | A User ID cannot be changed once it is set. | Change the business name instead; the User ID stays. | - | entities | 2026-10-22 |
| USER_ID_INVALID | 400 | User ID not usable | Choose a User ID that can be used. | Read the sentence shown and try another. | - | entities | 2026-10-22 |
| USER_ID_TAKEN | 409 | User ID taken | That User ID is already taken. | Choose another; it cannot be changed later. | - | entities | 2026-10-22 |
| VALIDATION_FAILED | 400 | Fields not valid | Some of what was sent is missing or not valid. | Fix the fields listed and send again. | - | validate | 2026-10-23 |
| VAULT_CHANGED | 409 | Vault changed | Changed since you opened it — reload? | Reload the vault, then save again. | - | governance | 2026-10-23 |
| VAULT_ENC_UNCONFIGURED | 503 | Vault enc unconfigured | Secure storage is not switched on yet, so nothing was stored. | Try again when it is switched on. | none ~ Tell support the code | identity-docs | 2026-10-22 |
| VAULT_VERSION_REQUIRED | 409 | Vault version required | This screen is older than the vault — reload it, then save. | Reload the screen, then save. | - | governance | 2026-10-22 |
| VERIFICATION_FAILED | 422 | Registry check failed | That registry number could not be confirmed. | Check the number and try again. | - | governance | 2026-10-23 |
| VIEW_ONLY | varies | View only | Your login can only view. | Ask the owner for edit access. | action:ask-owner:owner ~ Ask the owner for access | crm-groups | 2026-10-22 |
| VISIBILITY_CAPPED | 403 | Catalogue visibility closed | The catalogue cannot be that open for this business. | The sentence names who closed it; ask them. | - | entities | 2026-10-23 |
| VISIBILITY_NOT_MIGRATED | 409 | Visibility not migrated | Network visibility arrives after the next update. Nothing was changed; the item keeps its current visibility. | Apply the pending database update, then build again. | - | entities | 2026-11-07 |
| WEBHOOK_BAD_SIGNATURE | 401 | Delivery not signed | A message sent to this shop was not taken, because we could not check who sent it. | The sender must sign the delivery with the shared secret; nothing is needed from the shopkeeper. | - | capture | 2026-11-07 |
| WEBHOOK_VERIFY_REFUSED | 403 | Connection check refused | The messaging provider asked to connect, but its check did not match what this shop set up. | Check the verify token set in the provider and in this shop, then connect again. | - | capture | 2026-11-07 |
| WITHDRAWN | 403 | They withdrew consent | They withdrew their consent to offers on that channel. | Do not send offers there. | - | crm | 2026-10-23 |
| WORKBOOK_CUT | 413 | Workbook cut | This sheet is bigger than we read, so only part of it was read and nothing was imported. | Delete unused columns, or split the sheet, and upload again. | - | products | 2026-10-22 |
| WORK_BAD_REQUEST | 400 | Work request not valid | That list request is not valid. | Ask for one view at a time. | - | work | 2026-10-23 |
| WORK_STAFF_ONLY | 403 | Staff only | Sign in as staff to see Tasks and Orders. | Sign in with a staff login. | - | work | 2026-10-23 |
| WRITER_THREW | varies | Writer threw | A sign-in note could not be saved. Your sign-in is not affected. | Nothing to do. Tell support if it keeps happening. | - | signin-events | 2026-10-22 |
| WRONG_SCOPE | varies | Wrong scope | The key on this counter is not for selling. | Sign in to link it again. | - | verdict | 2026-10-22 |
| WRONG_VALUE | 422 | Field not valid | A field has a value of the wrong kind. | Use the kind of value the field asks for. | action:fix-field ~ Use the kind of value asked for | validate | 2026-10-22 |
| YEAR_CLOSED | 409 | Year closed | That financial year is closed. | Use a date in the open year. | action:fix-field ~ Use a date in the open year | books | 2026-10-22 |
| YEAR_CLOSE_REFUSED | 422 | Year cannot close yet | The year cannot be closed yet. | Read the reasons shown and fix each one. | action:fix-field ~ Fix each reason shown | books | 2026-10-23 |
| co_held_record | 409 | A record both parties hold | This chit is a record both parties hold, so it cannot be deleted. | Archive it instead. | - | chits | 2026-10-23 |
| code_already_used | 409 | Code already used | That code was already used. | Use the order that was made the first time. | - | chits | 2026-10-23 |
| dispute_open | 409 | A dispute is open | A dispute is open on this chit. | Resolve it first. | - | chits | 2026-10-23 |
| disputes_unknown | 503 | Could not check disputes | Could not check for open disputes. | Try again in a moment. | - | chits | 2026-10-23 |
| reason_required | 400 | A reason is needed to reject | Say why you are rejecting this bill. | Write the reason and try again. | - | chits | 2026-10-23 |
| status_conflict | 409 | Status changed under you | Someone else just changed this chit. | Look at it again, then try once more. | - | chits | 2026-10-23 |
| status_from_changed | 409 | Chit moved since you looked | This chit is not in the status you saw. It was not changed. | Look at it again, then choose again. | - | chits | 2026-11-11 |
| status_use_unneeded | 400 | Use is said with the acceptance | What the goods are for is only said when you accept the bill. | Accept the bill, or leave it out. | - | chits | 2026-11-11 |
| taken_back | 409 | Bill was taken back | This bill was cancelled or rejected after it was booked, so it cannot be reopened. | Ask the sender to send it again as a new bill. | - | chits | 2026-11-07 |
| use_refused | 409 | What the goods are for was not saved | What the goods are for could not be saved, so the bill was not accepted. | Look at the bill, then try again. | - | chits | 2026-11-11 |
| cash_basis_ground_missing | 200 | Cash basis: no ground on file | No cash-basis ground is on file. Pick the ground you rely on and ask your accountant. This is a note, never a block. | Pick a ground on the setup question, or ask your accountant. | - | accounting | 2026-12-10 |
| cash_basis_limit | 200 | Cash basis: sales look over the limit | Your recorded sales look over the limit for the ground you chose. This is a warning, not a refusal, and the limit is unconfirmed. | Ask your accountant which ground fits. | - | accounting | 2026-12-10 |
| ATT_INPUT_INVALID | 400 | Hours not accepted | Something in those hours is not in a form we can use. Nothing was saved. | Check the day, the times and the hours, then send again. | action:fix-field ~ Fix the hours | people | 2026-12-22 |
| ATT_SEAT | 403 | Hours are private | Only the owner and your own bookkeeper can do that. A person records their own hours. | Ask the owner of the shop to do it. | action:ask-owner:owner ~ Ask the owner for access | people | 2026-12-22 |
| ATT_UNAVAILABLE | 409 | Hours not ready | Hours cannot be recorded yet. They will be available shortly. | Try again later. | - | people | 2026-12-22 |
| ATT_SHIFT_OVERLAP | 409 | Shift overlaps | That overlaps another shift of the same person on that day. | Change the times, or cancel the other shift first. | action:fix-field ~ Change the times | people | 2026-12-22 |
| ATT_DAY_TOO_LONG | 409 | More than 24 hours | That makes more than 24 hours on one day. | Check the hours for that day. | action:fix-field ~ Check the hours | people | 2026-12-22 |
| ATT_WEEK_APPROVED | 409 | Week is approved | That week is approved. Ask the owner to reopen it, with a note, before changing it. | Ask the owner to reopen the week. | action:ask-owner:owner ~ Ask the owner to reopen it | people | 2026-12-22 |
| ATT_WEEK_EMPTY | 409 | No hours to approve | There are no hours in that week to approve. | Record the hours first. | - | people | 2026-12-22 |
| ATT_WEEK_ALREADY | 409 | Week already approved | That week is already approved. | Nothing more to do. | - | people | 2026-12-22 |
| ATT_WEEK_NOT_APPROVED | 409 | Week is not approved | That week is not approved, so there is nothing to reopen. | Nothing more to do. | - | people | 2026-12-22 |
| ATT_OVERTIME_OVER | 409 | Overtime too large | Overtime is more than the hours worked in the week. | Type overtime that is no more than the hours worked. | action:fix-field ~ Fix the overtime | people | 2026-12-22 |
| ATT_NOTE_NEEDED | 400 | A note is needed | Say why, in a few words. | Add a short note and send again. | action:fix-field ~ Add a note | people | 2026-12-22 |
| PAY_CALC_HOURS_NOT_APPROVED | 200 | Hours not approved | A week named for this person is not approved, so their pay was not worked out. | Approve the week in Hours, then work the pay out again. | none ~ Approve the week | people | 2026-12-22 |
| PAY_CALC_HOURS_CONFLICT | 200 | Hours sent two ways | Hours were sent in two ways for this person, so their pay was not worked out. | Send approved weeks, or typed hours and overtime, not both. | none ~ Send one way | people | 2026-12-22 |
| PAGE_OUT_OF_DATE | varies | This page is out of date | This page is out of date: reload to continue. | Reload this page. | action:refresh ~ Reload this page | web | 2026-12-23 |
<!-- codes:end -->
