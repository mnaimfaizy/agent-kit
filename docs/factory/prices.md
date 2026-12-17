# The Price list and the Estimated cost

The dashboard shows an **Estimated cost** for each run paid per token ([ADR 0058](../adr/0058-estimated-cost-is-shown-never-enforced-from-a-shipped-price-list.md)). It is display only: the sweep and the [Daily cap](budget.md), which counts raw tokens, never read it, and nothing starts, waits or stops because of money. The model proxy also reads the shipped list, never a Consumer's override, to refuse a request for a model priced above the run's own ([security audit, step 6](../security-audit.md)), so a Price list update can change which models a run accepts. The [dashboard](dashboard.md#today-against-the-daily-cap) shows it in the run ledger's last column, in the Spent foot row, on each engine's Budget tile, and names how fresh the prices are on the Price list tile.

## Where the Price list lives

Agent-kit ships it with each release as one data file (an object of numbers and strings with no code in it), [`cli/src/factory/prices/price-list.mjs`](../../cli/src/factory/prices/price-list.mjs). `agent-kit factory upgrade` brings the current one to a Consumer with the rest of the Kit, so a Consumer keeps no prices of their own unless they override one. Nothing fetches prices at runtime.

The file holds:

- per provider (`anthropic`, `openai`): the `checked` date (`YYYY-MM-DD`) the entries were last checked against the provider's own pricing and models pages, the `source` link to the pricing page, the `modelsSource` link to the page that says which models are retired, and the `kinds` the provider bills;
- per model: the price of each of those kinds in USD per million tokens (`input`, `cacheWrite`, `cacheRead`, `output`), and a `retired` flag. A retired model stays in the file, marked `retired`, so runs from earlier in the window keep a price. A model that has other IDs lists them as `aliases`. A `note` says how a price was read where the page is not plain.

A check updates the file only: new models are added, retired ones marked, and the `checked` dates and `source` links set. A model's prices are read from the provider's official page and never from memory or a third-party site. `scripts/factory-price.static.test.mjs` holds the contract: every provider has a checked date and a source, every model has a price for each kind its provider bills, and retired models are kept.

## What an estimate says

A run's estimate uses the [Token split](../../GLOSSARY.md) for each model that answered and the credential kind.

| The run                                                     | The ledger says                                          |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| Paid by an API key, all answering models have prices        | A figure summed across models and token kinds            |
| Paid by a subscription                                      | "not billed per token"                                   |
| Paid by an API key, an answering model lacks a price        | "no price for this model"                                |
| No usable split (an older release, an edited one, a QA run) | No figure                                                |
| A Stage still running                                       | No figure: its held tokens are a worst case, not a price |

The Spent foot row and each Budget tile add up the runs that have a figure. Each model's token kinds use that model's rates. A release with the original single-model usage format still uses the model recorded in that comment. The cache write price is the provider's 5-minute cache write price. An OpenAI run's split carries input and output only, so its cached input is priced as input and the estimate runs high. Where a model's price depends on the prompt length (Claude Haiku 5.5, OpenAI's long-context rates), the list holds the lower rate, so a long prompt costs more than the estimate says.

## Override one entry

A factory config (`.github/factory/config.json`) may set `prices`: one object per model ID, holding only the kinds to change, in USD per million tokens.

```json
{ "prices": { "claude-sonnet-5-5": { "input": 1.5, "output": 8 } } }
```

That entry's estimate changes and no other does. A model the list does not know needs all four kinds. Each price is a number of 0 or more; `agent-kit doctor` fails the `factory-config` check for a `prices` that is not an object, an entry that is not an object, a kind that is not one of the four, a price that is not such a number, or an unknown model with a kind missing. The dashboard drops a malformed entry whole rather than half apply it.

## What "prices may be out of date" means

The Price list tile names the date the prices were last checked: the oldest `checked` date of the providers. More than 45 days after it, the tile, the Spent foot row and each Budget tile say "prices may be out of date". It means the monthly check was missed (or, until it exists, not yet done by hand); the figures are still shown, from the prices as last checked. A check dated later than the read counts as fresh.

## Keeping it current

A scheduled agent, planned in [#901](https://github.com/mnaimfaizy/agent-kit/issues/901) and not yet running, will check the providers' official pricing and models pages on the 1st of each month and open a pull request that edits only this file, through `agent-kit pr open`, even when only the dates change. It will never merge its own pull request. Until it exists, the maintainer makes the check by hand.
