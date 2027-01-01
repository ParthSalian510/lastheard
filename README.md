# Lastheard

Tells you when a log source goes quiet: which one, since when, and how unusual that is for it.

![A page with 18 sources. Two are quiet: a firewall that stopped four hours ago and a backup that missed its last two nights.](docs/lastheard.png)

*Made-up sources. Each row is seven days, with one window for each hour. A lit window means the source spoke.*

## Why

When a firewall stops sending logs, nothing fails. Detection rules stop firing for it, and dashboards go on showing what they already have. People often find out much later, when they need the logs.

Lastheard is a small service that sits beside [Fluent Bit](https://fluentbit.io). It has no list to fill in. It finds your sources, learns when each one normally speaks, and sends one alert when a silence is too long for that source.

> fw-branch-2 has gone quiet. Last heard at 14:02, 25 minutes ago. It normally speaks at least every 4 minutes.

**It never sees your logs.** Fluent Bit gives it only a name and a number of lines for each source.

## Try it

You need Docker. This starts Lastheard, Fluent Bit and six made-up devices:

```
git clone https://github.com/ParthSalian510/lastheard
cd lastheard
docker compose up
```

Open http://localhost:4680. After about three minutes, `fw-branch-2` goes quiet.

## Connect your own Fluent Bit

**1. Add one filter and one output.** Change `match` to the tag of your logs, and `label_field` to the field that holds the device name.

```yaml
  filters:
    - name: log_to_metrics
      match: logs
      tag: lastheard
      metric_mode: counter
      metric_name: lines
      metric_description: Lines from each source
      label_field: host
      flush_interval_sec: 5

  outputs:
    - name: prometheus_exporter
      match: lastheard
      host: 0.0.0.0
      port: 2021
```

The filter counts lines and does not change them. If another output uses `match: '*'`, give it a narrower match, or it may receive the counts too. The counts page has no login and shows your source names, so let only Lastheard reach port 2021.

**2. Write `lastheard.json`.**

```json
{
  "timezone": "Asia/Kolkata",
  "collectors": [{ "name": "main", "url": "http://your-fluent-bit:2021/metrics" }],
  "alerts": [{ "type": "slack", "url": "env:SLACK_URL" }]
}
```

**3. Start it.** Set `SLACK_URL` in your shell first.

```
docker build -t lastheard .
docker run -d --name lastheard --restart unless-stopped -p 127.0.0.1:4680:4680 \
  -v "$PWD/lastheard.json:/etc/lastheard/lastheard.json:ro" -v lastheard:/data \
  -e SLACK_URL lastheard
```

The page has no login, so the command above shows it on this computer only. Keep the `lastheard` volume: it is the memory.

## Settings

Everything except `collectors` is optional. A spelling mistake stops the start with a message that names it. Restart Lastheard after a change.

| Setting | What it does |
| --- | --- |
| `timezone` | Used for "at night" and "at weekends". Default `UTC` |
| `weekend` | Default `["sat", "sun"]` |
| `collectors` | Each has a `name` and a `url`. Add `metric` or `label` if yours are not `log_metric_counter_lines` and `host` |
| `alerts` | Where alerts go. See below |
| `sources` | Rules by name. `*` stands for anything: `{ "match": "fw-*", "limit": "30m" }` |
| `maintenance` | `{ "match": "db*", "from": "2027-01-09T22:00", "to": "2027-01-10T02:30" }`, in your time zone |
| `ping` | An address to call every minute while Lastheard works, such as a [Healthchecks](https://healthchecks.io) one |
| `hostnames` | Names you use to open the page, if not `localhost` or an address |
| `every` | How often to read the counts. Default `30s` |

For a source you can set `limit` (a fixed longest silence, which replaces learning), `"ignore": true`, or `"learnSilences": true` to let silences that raised an alert count as normal.

| Alert type | Settings |
| --- | --- |
| `slack` | `url`. For Discord, add `/slack` to the end of the webhook address |
| `json` | `url`. Receives `text` and a list of `events` |
| `email` | `host`, `port` (587), `from`, `to`, `user`, `password` |

Write `env:NAME` in place of a secret, and Lastheard reads it from that environment variable. An alert that cannot be delivered is tried again for three days.

## How it decides

For each source, with weekdays and weekends apart, Lastheard learns from the last ten such days:

- the hours in which it normally speaks
- its longest normal pause in those hours

It reports a silence that is three times that pause, counted in normal hours only, and never before 10 minutes. So a busy firewall is reported in about 10 minutes, and a computer that sleeps every night wakes nobody.

- **Daily jobs:** if a source speaks every day at about the same time, one missed day is enough.
- **New sources:** for the first seven days, only a silence of three days is reported.
- **A broken collector:** if Fluent Bit cannot be read, or most of its sources stop together, you get one alert about the collector and not one for each source.
- **Restarts:** when Fluent Bit restarts, it forgets which sources it had. Lastheard remembers. Time when Lastheard itself was off does not count as silence.

## Can you trust it?

**The made-up weeks.** `npm run replay` plays eight weeks of 210 made-up sources, five times over, with 456 planted outages. I wrote down the pass mark before the first run and tuned the rule on other networks than these.

| Rule | Outages found | Middle wait | False alarms per week, per network |
| --- | --- | --- | --- |
| Lastheard | 339 of 456 (74%) | 2.3 h | 32.7 |
| Plain: 1 hour of silence | 308 of 456 (68%) | 57 min | 1561.7 |
| Plain: 24 hours of silence | 184 of 456 (40%) | 23.8 h | 101.4 |

Look at where it is weak too:

- **It found none of the 26 outages in irregular sources**, the ones that speak at random every few hours. Give those a `limit`.
- **It found none of the 29 outages in weekly jobs**, such as a backup on Sundays, and raised 159 false alarms about them over the five networks. Give those a `limit`, such as `8d`.
- 54% of the false alarms came on two public holidays that it was not told about. Add those days as `maintenance`. Most of the others came from people's computers that stayed off for a day, and from servers that are nearly silent at weekends. `ignore` or a `limit` helps there.

These weeks contain only the patterns I thought of. They are not real networks, and yours will differ.

**The real test.** On every change, GitHub starts real Fluent Bit 5.2.2, stops one source, restarts Fluent Bit and then Lastheard, and checks that exactly one alert arrives.

## What it cannot do

- It knows that a source is silent, not why.
- It knows a source by the name in its logs. A renamed device looks like one quiet source and one new one.
- If a relay puts its own name on everything, only the relay can be watched.
- A device that sends half of its logs looks fine.
- A name seen in only one hour raises no alert, because it may be a typing mistake.
- It watches at most 5,000 sources.

## You may not need this

- **You already run Prometheus:** [this one rule](example/prometheus/rules.yml) may be enough. It uses one limit for every source, and it stops reporting a source after about a day.
- **Your logs are in a SIEM and you have a device list:** look at [SIEM Pulse](https://github.com/abhinav7077/siem-pulse).
- **You want to check log files from cron:** look at [sourcepulse](https://github.com/NorthQuinn-Inc/sourcepulse).

## Help out

The most useful report is **a false alarm or a missed silence**. Say what kind of source it was and when it normally speaks. Please leave out real names. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to add a new kind of source to the replay.

## Work on it

You need [Node.js](https://nodejs.org) 24 or newer. Lastheard uses no other packages when it runs.

```
npm install
npm run demo     # the page with made-up sources
npm test
npm run replay
bash example/test.sh   # the real test, needs Docker
```

| Folder | What is in it |
| --- | --- |
| `core/` | The rule. It has no clock and no network, so weeks can be replayed in seconds |
| `service/` | Reading counts, memory, alerts and the page |
| `replay/` | The made-up weeks |
| `example/` | The example and the real test |

I built this with Claude, Anthropic's AI model. The checks above are there so that you do not have to take its word, or mine.

Licence: [Apache-2.0](LICENSE). The page's font is [Anek Latin](https://github.com/EkType/Anek) by Ek Type, under the [SIL Open Font Licence](service/anek-latin.LICENSE.txt).
