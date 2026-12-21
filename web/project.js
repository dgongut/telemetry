"use strict";

// One project's dashboard, drawn entirely from its summary: the page knows no
// project and no metric by name, so a new manifest needs no change here.

const PROJECT = projectFromPath();
const USAGE_PREVIEW = 12;
let charts = [];
let projectTone = null;
// Small lines drawn under some kpis once the page is in place.
let kpiSparks = [];
let days = 30;
try { days = Number(sessionStorage.getItem(`days:${PROJECT}`)) || 30; } catch (e) { /* private mode */ }
if (![7, 30, 90].includes(days)) days = 30;

function delta(current, previous) {
	const pill = trendPill(current, previous, t("vs_previous"));
	if (!pill) return `<span class="delta">&nbsp;</span>`;
	return `<span class="delta">${pill} ${escapeHtml(t("vs_previous"))}</span>`;
}

// A figure with its label, and a line of how it went day by day when there is one.
function kpi(label, value, extra, spark) {
	const line = spark && spark.filter((v) => v !== null && v !== undefined).length > 1;
	if (line) kpiSparks.push(spark);
	return `<div class="kpi${line ? " has-spark" : ""}"><div class="label">${escapeHtml(label)}</div>` +
		`<div class="value">${value}</div>${extra || ""}` +
		(line ? `<div class="kpi-spark"><canvas data-kpi-spark="${kpiSparks.length - 1}"></canvas></div>` : "") + `</div>`;
}

function drawKpiSparks(target) {
	const color = projectTone || palette()[0];
	target.querySelectorAll("[data-kpi-spark]").forEach((canvas) => {
		const values = kpiSparks[Number(canvas.dataset.kpiSpark)];
		const known = values.filter((v) => v !== null && v !== undefined);
		const low = Math.min(...known), high = Math.max(...known);
		const pad = Math.max((high - low) * 0.2, high * 0.02, 1);
		charts.push(new Chart(canvas, {
			type: "line",
			data: { labels: values.map((_, i) => i), datasets: [{ data: values, borderColor: color, borderWidth: 1.5,
				pointRadius: 0, tension: 0.35, spanGaps: true, fill: true, backgroundColor: areaFill(color, "33") }] },
			options: { animation: false, events: [],
				scales: { x: { display: false }, y: { display: false, min: Math.max(0, low - pad), max: high + pad } },
				plugins: { tooltip: { enabled: false } } },
		}));
	});
}

// Line charts start near their lowest value, not at 0: 520 to 590 has to read
// as growth. The axis still says where it starts.
const FITTED_Y = { beginAtZero: false, grace: "12%", ticks: { maxTicksLimit: 6 } };

function barRows(items, colorIndex) {
	const color = palette()[colorIndex || 0];
	return items.map((item) => `
		<div class="bar-row" title="${escapeHtml(item.title || "")}">
			<span class="name">${item.html}</span>
			<span class="track"><span class="fill" style="width:${Math.max(0, Math.min(100, item.share * 100))}%;background:${color}"></span></span>
			<span class="pct">${escapeHtml(item.value !== undefined ? item.value : pct(item.share))}</span>
		</div>`).join("");
}

function card(title, sub, body, extraClass) {
	return `<section class="card ${extraClass || ""}"><h2>${escapeHtml(title)}</h2>${sub ? `<p class="sub">${escapeHtml(sub)}</p>` : ""}${body}</section>`;
}

function chartBox(id, small) {
	return `<div class="chart ${small ? "small" : ""}"><canvas id="${id}"></canvas></div>`;
}

function drawDonut(id, entries) {
	const colors = palette();
	charts.push(new Chart(document.getElementById(id), {
		type: "doughnut",
		data: { labels: entries.map((e) => e.label), datasets: [{
			data: entries.map((e) => e.count), backgroundColor: entries.map((_, i) => colors[i % colors.length]), borderWidth: 0 }] },
		options: { cutout: "62%", plugins: { legend: { display: true, position: "right",
			labels: { boxWidth: 10, boxHeight: 10, padding: 8 } } } },
	}));
}

function drawColumns(id, entries, colorIndex) {
	const total = entries.reduce((sum, e) => sum + e.count, 0) || 1;
	charts.push(new Chart(document.getElementById(id), {
		type: "bar",
		data: { labels: entries.map((e) => e.label), datasets: [{
			data: entries.map((e) => e.count / total * 100), backgroundColor: palette()[colorIndex || 0], borderRadius: 4 }] },
		options: {
			scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: (v) => `${v} %` } } },
			plugins: { tooltip: { callbacks: { label: (c) => `${pct(c.raw / 100)} · ${fmt(entries[c.dataIndex].count)}` } } },
		},
	}));
}

function drawSeries(series) {
	const colors = palette();
	const main = projectTone || colors[0];
	const labels = series.days.map((day) => {
		const [, month, date] = day.split("-");
		return `${Number(date)}/${Number(month)}`;
	});
	charts.push(new Chart(document.getElementById("series"), {
		type: "line",
		data: { labels, datasets: [
			{ label: t("daily"), data: series.daily, borderColor: main, backgroundColor: areaFill(main),
				fill: true, tension: 0.3, pointRadius: 0, borderWidth: 2 },
			{ label: t("rolling"), data: series.rolling7, borderColor: colors[1], borderDash: [5, 4],
				tension: 0.3, pointRadius: 0, borderWidth: 1.5 },
		] },
		options: {
			interaction: { mode: "index", intersect: false },
			scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, autoSkip: true } }, y: FITTED_Y },
		},
	}));
}

function drawHeadline(headline) {
	const color = projectTone || palette()[0];
	const labels = headline.days.map((day) => {
		const [, month, date] = day.split("-");
		return `${Number(date)}/${Number(month)}`;
	});
	charts.push(new Chart(document.getElementById("series"), {
		type: "line",
		data: { labels, datasets: [{ label: headline.label, data: headline.values, borderColor: color,
			backgroundColor: areaFill(color), fill: true, tension: 0.3, pointRadius: 0, borderWidth: 2, spanGaps: true }] },
		options: {
			interaction: { mode: "index", intersect: false },
			scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, autoSkip: true } }, y: FITTED_Y },
		},
	}));
}

function drawMonthly(months) {
	const colors = palette();
	const locale = LANG === "es" ? "es-ES" : "en-GB";
	const labels = months.map((m) => {
		const [year, month] = m.month.split("-").map(Number);
		return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(locale, { month: "short", year: "2-digit", timeZone: "UTC" });
	});
	charts.push(new Chart(document.getElementById("monthly"), {
		type: "bar",
		data: { labels, datasets: [
			{ label: t("active"), data: months.map((m) => m.active), backgroundColor: colors[0], borderRadius: 4 },
			{ label: t("monthly_new"), data: months.map((m) => m.new), backgroundColor: colors[1], borderRadius: 4 },
			{ label: t("monthly_retained"), data: months.map((m) => m.retained), backgroundColor: colors[2], borderRadius: 4 },
		] },
		options: {
			interaction: { mode: "index", intersect: false },
			scales: { x: { grid: { display: false } }, y: { beginAtZero: true } },
			plugins: { legend: { display: true, position: "bottom", labels: { boxWidth: 10, boxHeight: 10 } } },
		},
	}));
}

function usageCard(group, index, single) {
	// With one instance "% of installations" is always 100 %: the bars compare
	// how many times each one was used instead, and show that number.
	const most = Math.max(1, ...group.items.map((item) => item.total));
	if (single) group.items.sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
	const items = group.items.map((item, position) => ({
		html: `<span class="rank${position < 3 ? " top" : ""}">${position + 1}</span>${escapeHtml(item.label)}`,
		title: `${item.key} · ${t("times", { n: fmt(item.total) })}`,
		share: single ? item.total / most : item.share,
		value: single ? fmt(item.total) : undefined,
	}));
	const hidden = items.length > USAGE_PREVIEW;
	const body = `<div class="bars" data-usage="${index}">${barRows(hidden ? items.slice(0, USAGE_PREVIEW) : items, index % 3)}</div>` +
		(hidden ? `<button type="button" class="more" data-more="${index}">${escapeHtml(t("show_all", { n: items.length }))}</button>` : "");
	const sub = single ? t("usage_sub_single") : t("usage_sub");
	return { html: card(group.label, group.description ? `${group.description} ${sub}` : sub, body), items };
}

function render(data) {
	charts.forEach((chart) => chart.destroy());
	charts = [];
	kpiSparks = [];
	const target = document.getElementById("dashboard");
	const k = data.kpis;
	const metrics = data.metrics;
	const single = data.project.single_instance;

	const totals = data.totals || [];
	const kpis = single ? [] : [
		kpi(t("active"), fmt(k.active), delta(k.active, k.active_previous), data.series.daily),
		kpi(t("new"), fmt(k.new), delta(k.new, k.new_previous)),
	];
	for (const total of totals) kpis.push(kpi(total.label, fmt(total.value), delta(total.value, total.previous), total.values));
	for (const metric of metrics) {
		if (!metric.kpi) continue;
		const extra = metric.kpi.kind === "sum" && !single
			? `<span class="delta">${escapeHtml(t("per_install", { n: fmt1(metric.kpi.mean) }))}</span>` : "";
		const line = data.headline && data.headline.key === metric.key ? data.headline.values : null;
		kpis.push(kpi(metric.kpi_label, metric.kpi.kind === "sum" ? fmt(metric.kpi.value) : fmt1(metric.kpi.value), extra, line));
	}
	// A web page has no version anyone runs: with totals to show, it says nothing.
	if (k.latest_version && !(single && totals.length)) {
		kpis.push(single
			? kpi(t("version"), escapeHtml(k.latest_version))
			: kpi(t("latest"), escapeHtml(pct(k.latest_version_share)),
				`<span class="delta">${escapeHtml(k.latest_version)}</span>`));
	}

	if (!k.active) {
		target.innerHTML = `<div class="grid kpis">${kpis.join("")}</div><p class="empty">${escapeHtml(t("no_data"))}</p>`;
		drawKpiSparks(target);
		return;
	}

	const usage = data.usage.map((group, index) => usageCard(group, index, single));
	const charted = metrics.filter((m) => m.reported && ["histogram", "bar", "donut"].includes(m.chart));
	const adoption = metrics.filter((m) => m.reported && (m.chart === "adoption" || m.chart === "nonzero"))
		.sort((a, b) => b.share - a.share);

	// A single instance has nothing to say with "active installations per day":
	// it leads with its headline metric, or else with its first total.
	const headline = data.headline || (single && totals.length
		? { label: totals[0].label, days: totals[0].days, values: totals[0].values, sub: t("totals_sub") } : null);
	const small = [
		...(single ? [] : [
			card(t("versions"), t("versions_sub"), chartBox("versions", true)),
			card(t("arch"), t("arch_sub"), chartBox("arch", true)),
		]),
		...charted.map((m, i) => card(m.label, t("reported_by", { n: fmt(m.reported) }), chartBox(`metric-${i}`, true))),
	];

	target.innerHTML = `
		<div class="grid kpis">${kpis.join("")}</div>
		${headline
			? card(t("headline_title", { label: headline.label }), headline.sub || t("headline_sub"), chartBox("series"))
			: card(t("daily_title"), t("daily_sub"), chartBox("series"))}
		${data.monthly.length >= 2 && !single ? card(t("monthly_title"), t("monthly_sub"), chartBox("monthly")) : ""}
		${usage.map((u) => u.html).join("")}
		<div class="grid two">${small.join("")}</div>
		${adoption.length ? card(t("adoption"), t("adoption_sub"), `<div class="bars">${barRows(adoption.map((m) => ({
			html: escapeHtml(m.label), title: `${m.description} · ${t("reported_by", { n: fmt(m.reported) })}`, share: m.share,
		})), 1)}</div>`) : ""}`;

	drawKpiSparks(target);
	if (headline) drawHeadline(headline);
	else drawSeries(data.series);
	if (data.monthly.length >= 2 && !single) drawMonthly(data.monthly);
	if (!single) {
		drawDonut("versions", data.versions);
		drawDonut("arch", data.arch);
	}
	charted.forEach((metric, i) => {
		const id = `metric-${i}`;
		if (metric.chart === "donut") drawDonut(id, metric.data.filter((e) => e.count));
		else drawColumns(id, metric.data, i % 2 ? 2 : 1);
	});

	target.querySelectorAll("[data-more]").forEach((button) => {
		button.addEventListener("click", () => {
			const index = Number(button.dataset.more);
			const list = target.querySelector(`[data-usage="${index}"]`);
			const expanded = button.dataset.expanded === "1";
			const items = usage[index].items;
			list.innerHTML = barRows(expanded ? items.slice(0, USAGE_PREVIEW) : items, index % 3);
			button.dataset.expanded = expanded ? "0" : "1";
			button.textContent = expanded ? t("show_all", { n: items.length }) : t("show_less");
		});
	});
}

function header(project) {
	document.title = `${project.name} · stats`;
	projectTone = projectColor(project);
	document.documentElement.style.setProperty("--project", projectTone);
	document.getElementById("name").innerHTML = `${projectMark(project, true)}<span>${escapeHtml(project.name)}</span>`;
	document.getElementById("description").textContent = project.description;
	const links = [`<a href="/">${escapeHtml(t("back"))}</a>`,
		`<a href="/${encodeURIComponent(project.id)}/privacy">${escapeHtml(t("privacy"))}</a>`];
	for (const link of project.links || []) {
		links.push(`<a href="${escapeHtml(link.url)}" rel="noopener">${escapeHtml(link.label)}</a>`);
	}
	if (project.repo) links.push(`<a href="${escapeHtml(project.repo)}" rel="noopener">${escapeHtml(t("source"))}</a>`);
	document.getElementById("links").innerHTML = links.join(" · ");
}

function load() {
	document.querySelectorAll("#ranges [data-days]").forEach((button) => {
		button.setAttribute("aria-pressed", String(Number(button.dataset.days) === days));
	});
	const target = document.getElementById("dashboard");
	target.classList.add("is-loading");
	api(`/v1/projects/${encodeURIComponent(PROJECT)}/summary?days=${days}`).then((data) => {
		header(data.project);
		render(data);
		target.classList.remove("is-loading");
		// Restarted on every range, so a new range fades in instead of jumping.
		target.classList.remove("fade-in");
		void target.offsetWidth;
		target.classList.add("fade-in");
		const when = new Date(data.generated_at * 1000).toLocaleString(LANG === "es" ? "es-ES" : "en-GB",
			{ dateStyle: "medium", timeStyle: "short" });
		document.getElementById("footer").textContent = t("updated", { t: when });
	}).catch(() => {
		target.classList.remove("is-loading");
		showError("dashboard");
	});
}

document.querySelectorAll("#ranges [data-days]").forEach((button) => {
	button.addEventListener("click", () => {
		days = Number(button.dataset.days);
		try { sessionStorage.setItem(`days:${PROJECT}`, String(days)); } catch (e) { /* private mode */ }
		load();
	});
});

document.getElementById("dashboard").innerHTML = `<p class="empty">${escapeHtml(t("loading"))}</p>`;
load();
