frappe.provide("ifrs_reporting");

ifrs_reporting.after_template_render = function () {
	const report = frappe.query_report;
	if (!report.get_filter_value("report_template")) {
		remove_expand_collapse_buttons(report);
		return;
	}
	if (!report._template_rendering && report._template_display_data !== report.data) {
		report._template_source = nest_template_rows(drop_restated_account_trees(report.data));
		// open by default, so the statement reads the same as the standard report
		report._expanded_accounts = collect_expandable_keys(report._template_source);
		render_template_accounts(report);
	}
	$(report.page.wrapper).off("click.template-accounts").on(
		"click.template-accounts", ".template-account-toggle", function (event) {
			event.preventDefault();
			event.stopPropagation();
			const key = this.dataset.treeKey;
			if (report._expanded_accounts.has(key)) report._expanded_accounts.delete(key);
			else report._expanded_accounts.add(key);
			render_template_accounts(report);
		}
	);
	add_expand_collapse_buttons(report);
};

ifrs_reporting.remove_expand_collapse_buttons = remove_expand_collapse_buttons;

function remove_expand_collapse_buttons(report) {
	(report._template_buttons || []).forEach((button) => button.remove());
	report._template_buttons = [];
}

function add_expand_collapse_buttons(report) {
	remove_expand_collapse_buttons(report);
	if (!collect_expandable_keys(report._template_source).size) return;
	const is_current = () => report._template_source === report.data
		|| report._template_display_data === report.data;
	report._template_buttons = [
		report.page.add_inner_button(__("Expand All"), () => {
			if (!is_current()) return;
			report._expanded_accounts = collect_expandable_keys(report._template_source);
			render_template_accounts(report);
		}),
		report.page.add_inner_button(__("Collapse All"), () => {
			if (!is_current()) return;
			report._expanded_accounts = new Set();
			render_template_accounts(report);
		}),
	];
}

function drop_restated_account_trees(source) {
	// A line the statement already breaks down underneath it must not expand into the
	// same ledgers as well. The block total carries every ledger of every group below
	// it, so expanding it restates the group lines that are printed next -- and each of
	// those expands to the same ledgers again. Only the deepest line of a statement
	// keeps its ledgers, which is where a reader expects to find them.
	const segments = Object.keys(source.find((row) => row.segment_values)?.segment_values || {});

	for (const segment of segments.length ? segments : [""]) {
		const rows = source
			.map((row) => (segment ? row.segment_values?.[segment] : row))
			.filter(Boolean);

		rows.forEach((values, index) => {
			if (values.is_blank_line) return;
			const next = rows.slice(index + 1).find((row) => row && !row.is_blank_line);
			if (next && (next.indent || 0) > (values.indent || 0)) values.account_tree = [];
		});
	}

	return source;
}

function nest_template_rows(source) {
	"use strict";
	// The statement prints the whole chart of accounts, so a line's children are the rows
	// beneath it rather than an account tree of its own. Hang them off their parent by
	// indentation, which is what gives the two column layout the same collapsing as the
	// standard report.
	const segments = Object.keys(source.find((row) => row.segment_values)?.segment_values || {});
	const streams = (segments.length ? segments : [""]).map((segment) => {
		const roots = [];
		const stack = [];

		for (const row of source) {
			const values = segment ? row.segment_values?.[segment] : row;
			if (!values) continue;

			const node = { ...values };
			const indent = node.indent || 0;

			while (stack.length && (stack.at(-1).indent || 0) >= indent) stack.pop();

			if (stack.length && !node.is_blank_line) {
				const parent = stack.at(-1);
				if (!parent.template_children) {
					parent.template_children = true;
					parent.account_tree = [];
				}
				parent.account_tree.push({
					account: node.account,
					account_name: node.account_name,
					values: node,
				});
			} else {
				roots.push(node);
			}

			if (!node.is_blank_line) stack.push(node);
		}

		return roots;
	});

	if (!segments.length) return streams[0];

	const length = Math.max(...streams.map((rows) => rows.length));

	return Array.from({ length }, (_, index) => ({
		_segment_info: source[0]._segment_info,
		segment_values: Object.fromEntries(
			segments.map((segment, position) => [segment, streams[position][index] || { is_blank_line: true }])
		),
	}));
}

function collect_expandable_keys(source) {
	const keys = new Set();

	function visit(values, key) {
		const nodes = values?.account_tree || [];
		if (!nodes.length) return;
		keys.add(key);
		nodes.forEach((node, index) => {
			if (values.template_children) visit(node.values, `${key}/${index}`);
			else visit({ account_tree: node.children }, `${key}/${node.account}`);
		});
	}

	source.forEach((row, index) => {
		if (row.segment_values) {
			Object.entries(row.segment_values).forEach(([segment, values]) =>
				visit(values, `${segment}:${index}`));
		} else {
			visit(row, `:${index}`);
		}
	});

	return keys;
}
function render_template_accounts(report) {
	const source = report._template_source;
	const segmentIds = Object.keys(source.find((row) => row.segment_values)?.segment_values || {});
	if (!segmentIds.length) segmentIds.push("");
	const streams = segmentIds.map((segment) => {
		const rows = [];
		function append(values, key, indent) {
			values = { ...values, tree_key: key, indent };
			rows.push(values);
			if (!report._expanded_accounts.has(key)) return;
			(values.account_tree || []).forEach((node, position) => {
				if (values.template_children) {
					// a row of the statement in its own right; it already carries its
					// indentation, its emphasis and its own children
					append(node.values, `${key}/${position}`, node.values.indent ?? indent + 1);
					return;
				}
				append({ ...node.values, account: node.account, account_name: node.account_name,
					total: report.get_filter_value("accumulated_values") === 0
						? Object.values(node.values).reduce((sum, value) => sum + value, 0) : 0,
					currency: values.currency, is_detail: true, italic: true,
					period_start_date: values.period_start_date, period_end_date: values.period_end_date,
					account_tree: node.children }, `${key}/${node.account}`, indent + 1);
			});
		}
		source.forEach((row, index) => {
			const values = segment ? row.segment_values?.[segment] : row;
			if (values) append(values, `${segment}:${index}`, values.indent || 0);
		});
		return rows;
	});
	const data = [];
	const length = Math.max(...streams.map((rows) => rows.length));
	for (let index = 0; index < length; index++) {
		if (!segmentIds[0]) {
			data.push(streams[0][index]);
			continue;
		}
		const row = { segment_values: {}, _segment_info: source[0]._segment_info };
		segmentIds.forEach((segment, position) => {
			const values = streams[position][index] || { is_blank_line: true };
			row.segment_values[segment] = values;
			for (const [key, value] of Object.entries(values)) row[`${segment}_${key}`] = value;
		});
		data.push(row);
	}
	report.data = data;
	report._template_display_data = data;
	report._template_rendering = true;
	try { report.render_datatable(); }
	finally { report._template_rendering = false; }
}
