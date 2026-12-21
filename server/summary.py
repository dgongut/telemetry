"""
Aggregates for the dashboard.

Everything that leaves the server leaves as a count or a share. The web never
sees a row, so publishing the dashboard publishes no installation.

Shares are taken over the installations that reported the field, not over all
of them: an older version that does not send a metric yet must not read as
"nobody uses it".
"""

import calendar
import json
import re
import time
from collections import Counter

from db import day_offset, today
from manifest import bucket_of, text
import rollup
from validate import metric_value

RANGES = (7, 30, 90)
TOP_VERSIONS = 6


def _version_key(version):
	"""
	Sorts 5.0.0 above 5.0.0_RC4, and both above 4.9.9.

	Anything that does not start with a dotted number sorts lowest.
	"""
	match = re.match(r"(\d+)(?:\.(\d+))?(?:\.(\d+))?(.*)", version)
	if not match:
		return (-1, -1, -1, 0, version)
	major, minor, patch, rest = match.groups()
	# A release beats any prerelease of the same number.
	return (int(major), int(minor or 0), int(patch or 0), 0 if rest else 1, rest)


def _day_start(day):
	return calendar.timegm(time.strptime(day, "%Y-%m-%d"))


def _active_between(db, project, first_day, last_day):
	rows = db.query(
		"SELECT COUNT(DISTINCT install_id) AS n FROM daily WHERE project = ? AND day BETWEEN ? AND ?",
		(project, first_day, last_day))
	return rows[0]["n"]


def _new_between(db, project, first_day, last_day):
	rows = db.query(
		"SELECT COUNT(*) AS n FROM installs WHERE project = ? AND first_seen >= ? AND first_seen < ?",
		(project, _day_start(first_day), _day_start(day_offset(last_day, 1))))
	return rows[0]["n"]


def _series(db, project, first_day, last_day):
	"""Active installations per day, and over the seven days ending on each."""
	rows = db.query(
		"SELECT day, install_id FROM daily WHERE project = ? AND day BETWEEN ? AND ?",
		(project, day_offset(first_day, -6), last_day))
	by_day = {}
	for row in rows:
		by_day.setdefault(row["day"], set()).add(row["install_id"])

	days, daily, rolling = [], [], []
	day = first_day
	while day <= last_day:
		days.append(day)
		daily.append(len(by_day.get(day, ())))
		window = set()
		for back in range(7):
			window |= by_day.get(day_offset(day, -back), set())
		rolling.append(len(window))
		day = day_offset(day, 1)
	return {"days": days, "daily": daily, "rolling7": rolling}


def _headline_series(db, manifest, first_day, last_day, lang):
	"""
	The headline metric day by day, added up over the installations that sent
	it that day. Days without any ping are None, not 0: no data is not "nobody".
	"""
	key = manifest.get("headline")
	if not key:
		return None
	metric = next(m for m in manifest["metrics"] if m["key"] == key)
	rows = db.query(
		"SELECT day, metrics FROM daily WHERE project = ? AND day BETWEEN ? AND ?",
		(manifest["id"], first_day, last_day))
	by_day = {}
	for row in rows:
		try:
			value = metric_value(metric, json.loads(row["metrics"]).get(key))
		except (ValueError, TypeError):
			value = None
		if value is not None:
			by_day[row["day"]] = by_day.get(row["day"], 0) + value

	days, values = [], []
	day = first_day
	while day <= last_day:
		days.append(day)
		values.append(by_day.get(day))
		day = day_offset(day, 1)
	latest = next((value for value in reversed(values) if value is not None), None)
	return {"key": key, "label": text(metric.get("kpi_label") or metric["label"], lang),
			"days": days, "values": values, "latest": latest}


def _totals(db, manifest, first_day, last_day, previous_first, lang):
	"""
	Each of the manifest's totals over the period and the one before, and day
	by day up to yesterday: today is still arriving, and would read as a drop.
	"""
	if not manifest.get("totals"):
		return []
	rows = db.query(
		"""SELECT daily.day AS day, usage.key AS key, SUM(usage.value) AS total
		FROM daily, json_each(daily.usage) AS usage
		WHERE daily.project = ? AND daily.day BETWEEN ? AND ?
		GROUP BY daily.day, usage.key""",
		(manifest["id"], previous_first, last_day))

	result = []
	for total in manifest["totals"]:
		key = total["key"]
		matches = (lambda k: k.startswith(key)) if key.endswith("_") else (lambda k: k == key)
		by_day = {}
		for row in rows:
			if matches(row["key"]):
				by_day[row["day"]] = by_day.get(row["day"], 0) + row["total"]
		days, values = [], []
		day = day_offset(first_day, -1)
		while day < last_day:
			days.append(day)
			values.append(by_day.get(day, 0))
			day = day_offset(day, 1)
		result.append({
			"key": key,
			"label": text(total["label"], lang),
			"value": sum(value for day, value in by_day.items() if day >= first_day),
			"previous": sum(value for day, value in by_day.items() if day < first_day),
			"days": days,
			"values": values,
		})
	return result


def _project_header(manifest, lang):
	return {"id": manifest["id"], "name": manifest["name"],
			"description": text(manifest["description"], lang), "repo": manifest["repo"],
			"single_instance": manifest.get("single_instance", False),
			"color": manifest.get("color"), "icon": manifest.get("icon"),
			"links": [{"label": text(link["label"], lang), "url": link["url"]}
					for link in manifest.get("links", [])]}


def _metric_summary(metric, values, lang):
	"""One metric over the installations that reported it."""
	summary = {
		"key": metric["key"],
		"type": metric["type"],
		"chart": metric["chart"],
		"label": text(metric["label"], lang),
		"description": text(metric["description"], lang),
		"reported": len(values),
	}
	if not values:
		return summary

	if metric["type"] in ("int", "number"):
		total = sum(values)
		summary["kpi_label"] = text(metric.get("kpi_label") or metric["label"], lang)
		if metric.get("kpi") == "sum":
			summary["kpi"] = {"kind": "sum", "value": total, "mean": total / len(values)}
		elif metric.get("kpi") == "mean":
			summary["kpi"] = {"kind": "mean", "value": total / len(values)}
		if metric["chart"] == "histogram":
			counts = Counter(bucket_of(metric["buckets"], value) for value in values)
			summary["data"] = [{"label": label, "count": counts.get(label, 0)}
							for label, _, _ in metric["buckets"]]
		elif metric["chart"] == "nonzero":
			summary["share"] = sum(1 for value in values if value > 0) / len(values)
	elif metric["type"] == "bool":
		summary["share"] = sum(1 for value in values if value) / len(values)
	elif metric["type"] == "enum":
		counts = Counter(values)
		labels = metric.get("value_labels") or {}
		summary["data"] = [{"label": text(labels.get(value), lang) or value, "value": value,
							"count": counts.get(value, 0)} for value in metric["values"]]
	return summary


def _readable(name):
	"""
	A counter's name from the code as words: settingsToggle and
	settings_toggle both read "Settings toggle". For keys the manifest gives
	no label and shows as they are; the key itself stays in the tooltip.
	"""
	words = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name).replace("_", " ").split()
	if not words:
		return name
	phrase = " ".join(word.lower() if word[1:].islower() or len(word) == 1 else word for word in words)
	return phrase[0].upper() + phrase[1:]


def _usage_summary(db, manifest, first_day, last_day, active, lang):
	rows = db.query(
		"""SELECT usage.key AS key, COUNT(DISTINCT daily.install_id) AS installs, SUM(usage.value) AS total
		FROM daily, json_each(daily.usage) AS usage
		WHERE daily.project = ? AND daily.day BETWEEN ? AND ?
		GROUP BY usage.key""",
		(manifest["id"], first_day, last_day))

	spec = manifest["usage"]
	groups = [{"prefix": group["prefix"], "label": text(group["label"], lang),
				"description": text(group["description"], lang), "display": group["display"], "items": []}
			for group in spec["groups"]]
	other = {"prefix": "", "label": "Other", "description": "", "display": "{name}", "items": []}

	# A counter that is a total on its own is already a figure at the top.
	shown_as_total = {total["key"] for total in manifest.get("totals", []) if not total["key"].endswith("_")}
	for row in rows:
		key = row["key"]
		if key in shown_as_total:
			continue
		group = next((candidate for candidate in groups if key.startswith(candidate["prefix"])), other)
		name = key[len(group["prefix"]):]
		shown = group["display"].replace("{name}", name)
		# Only a key shown bare gets turned into words: "/{name}" says it is a command.
		label = text(spec["labels"].get(key), lang) or (_readable(name) if group["display"] == "{name}" else shown)
		group["items"].append({
			"key": key,
			"label": label,
			"installs": row["installs"],
			"share": row["installs"] / active if active else 0,
			"total": row["total"],
		})

	result = []
	for group in groups + [other]:
		group["items"].sort(key=lambda item: (-item["installs"], -item["total"], item["key"]))
		del group["display"]
		if group["items"]:
			result.append(group)
	return result


def project(db, manifest, days, lang="en", now=None):
	"""The whole dashboard for one project over the last `days` days."""
	last_day = today(now)
	first_day = day_offset(last_day, -(days - 1))
	previous_last = day_offset(first_day, -1)
	previous_first = day_offset(previous_last, -(days - 1))
	project_id = manifest["id"]

	active = _active_between(db, project_id, first_day, last_day)
	installs = db.query(
		"SELECT version, arch, metrics FROM installs WHERE project = ? AND last_seen >= ?",
		(project_id, _day_start(first_day)))

	versions = Counter(row["version"] for row in installs)
	# The newest version anyone is on, as long as enough are on it: a single
	# hand-made ping claiming 99.0.0 must not become "the latest version".
	threshold = max(2, len(installs) // 100)
	credible = [version for version, count in versions.items() if count >= threshold] or list(versions)
	latest = max(credible, key=_version_key) if credible else None

	top = versions.most_common(TOP_VERSIONS)
	shown_versions = [{"label": version, "count": count} for version, count in top]
	rest = sum(versions.values()) - sum(count for _, count in top)
	if rest:
		shown_versions.append({"label": "other", "count": rest})

	parsed = [json.loads(row["metrics"]) for row in installs]
	metrics = []
	for metric in manifest["metrics"]:
		values = [metric_value(metric, entry[metric["key"]]) for entry in parsed if metric["key"] in entry]
		values = [value for value in values if value is not None]
		metrics.append(_metric_summary(metric, values, lang))

	return {
		"project": _project_header(manifest, lang),
		"days": days,
		"generated_at": int(now if now is not None else time.time()),
		"kpis": {
			"active": active,
			"active_previous": _active_between(db, project_id, previous_first, previous_last),
			"new": _new_between(db, project_id, first_day, last_day),
			"new_previous": _new_between(db, project_id, previous_first, previous_last),
			"latest_version": latest,
			"latest_version_share": versions.get(latest, 0) / len(installs) if installs else 0,
		},
		# Up to yesterday: today is still arriving, and would always read as a drop.
		"series": _series(db, project_id, day_offset(first_day, -1), day_offset(last_day, -1)),
		# Up to today: unlike installations, a headline value is a snapshot
		# that does not grow as the day goes on.
		"headline": _headline_series(db, manifest, first_day, last_day, lang),
		"totals": _totals(db, manifest, first_day, last_day, previous_first, lang),
		# Every complete month, however old: this is the part that is kept.
		"monthly": rollup.history(db, project_id),
		"versions": shown_versions,
		"arch": [{"label": arch or "unknown", "count": count}
				for arch, count in Counter(row["arch"] for row in installs).most_common()],
		"metrics": metrics,
		"usage": _usage_summary(db, manifest, first_day, last_day, active, lang),
	}


def overview(db, manifests, lang="en", now=None):
	"""One card per project for the landing page."""
	last_day = today(now)
	cards = []
	for manifest in manifests.values():
		first_day = day_offset(last_day, -29)
		card = _project_header(manifest, lang)
		previous_first = day_offset(first_day, -30)
		card.update({
			"active_30": _active_between(db, manifest["id"], first_day, last_day),
			# The 30 days before, for the change the card shows.
			"active_prev_30": _active_between(db, manifest["id"], previous_first, day_offset(first_day, -1)),
			"active_7": _active_between(db, manifest["id"], day_offset(last_day, -6), last_day),
			"new_30": _new_between(db, manifest["id"], first_day, last_day),
			"sparkline": _series(db, manifest["id"], day_offset(first_day, -1), day_offset(last_day, -1))["rolling7"],
		})
		headline = _headline_series(db, manifest, first_day, last_day, lang)
		if headline:
			# The change is from the first value of the period to the latest.
			first = next((value for value in headline["values"] if value is not None), None)
			card["headline"] = {"label": headline["label"], "latest": headline["latest"], "first": first}
			card["sparkline"] = [value or 0 for value in headline["values"]]
		totals = _totals(db, manifest, first_day, last_day, previous_first, lang)
		if totals and not headline:
			card["totals"] = [{"label": total["label"], "value": total["value"], "previous": total["previous"]}
							for total in totals[:2]]
			card["sparkline"] = totals[0]["values"]
		cards.append(card)
	# A single instance would always sit last behind projects with many installs.
	# Totals are left out: a thousand page views are not a thousand users, and
	# would push a web page above the projects people actually run.
	cards.sort(key=lambda card: -max(card["active_30"], (card.get("headline") or {}).get("latest") or 0))
	return cards
