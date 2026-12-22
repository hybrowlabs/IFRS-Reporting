frappe.provide("ifrs_reporting");

ifrs_reporting.after_template_render = function () {
	const report = frappe.query_report;
	if (!report.get_filter_value("report_template")) {
		remove_expand_collapse_buttons(report);
		return;
	}
	if (!report._template_rendering && report._template_display_data !== report.data) {
		report._template_source = nest_template_rows(drop_restated_account_trees(report.data));
		// everything starts collapsed; Expand All opens the lot
		report._expanded_accounts = new Set();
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
	wrap_export_and_print(report);
	hide_stock_tree_footer(report);
	add_expand_collapse_buttons(report);
	// the standard statements ask the table to hide every row deeper than indent 3
	// (initial_depth) right before this hook runs; a template shows its own depth
	report.datatable?.rowmanager.setTreeDepth(Number.MAX_SAFE_INTEGER);
};

// The stock Expand All / Collapse All sit in the report footer, which is built after the
// table; a template report has its own pair in the toolbar, so drop the stock one.
function hide_stock_tree_footer(report) {
	if (report._template_footer_wrapped) return;
	report._template_footer_wrapped = true;
	const original = report.show_footer_message.bind(report);
	report.show_footer_message = (...args) => {
		original(...args);
		if (report.get_filter_value("report_template")) report.$tree_footer?.remove();
	};
}

ifrs_reporting.remove_expand_collapse_buttons = remove_expand_collapse_buttons;

// Export and Print read the rows on screen, so a statement left collapsed would leave
// the ledgers out of the file. Open everything for the duration of the call, then put the
// reader's view back.
function wrap_export_and_print(report) {
	if (report._template_export_wrapped) return;
	report._template_export_wrapped = true;

	for (const method of ["get_data_for_csv", "get_data_for_print"]) {
		const original = report[method].bind(report);
		report[method] = (...args) => {
			if (!report.get_filter_value("report_template") || !report._template_source) {
				return original(...args);
			}
			const view = report._expanded_accounts;
			report._expanded_accounts = collect_expandable_keys(report._template_source);
			render_template_accounts(report);
			try {
				return original(...args);
			} finally {
				report._expanded_accounts = view;
				render_template_accounts(report);
			}
		};
	}
}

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
			if (is_spacer(values)) return;
			const next = rows.slice(index + 1).find((row) => row && !is_spacer(row));
			if (next && (next.indent || 0) > (values.indent || 0)) values.account_tree = [];
		});
	}

	return source;
}

// A section heading (a Blank Line row carrying a display name) is a real line that owns
// the rows below it; only a nameless blank line is spacing.
function is_spacer(values) {
	return Boolean(values.is_blank_line) && !(values.account_name || values.account);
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

		// the server pads the shorter column with bare blank rows (no indent); they carry
		// nothing and would stay on screen as empty lines once the groups are closed, and
		// the columns are padded back to the same length below
		const lines = source
			.map((row) => (segment ? row.segment_values?.[segment] : row))
			.filter((values) => values && !(values.is_blank_line && values.indent === undefined));

		lines.forEach((values, position) => {
			const node = { ...values };
			// a spacer sits with the line that follows it: inside the open group when that
			// line is deeper, outside it otherwise
			const following = is_spacer(node) ? lines.slice(position + 1).find((line) => !is_spacer(line)) : null;
			const indent = (following ? following.indent : node.indent) || 0;

			while (stack.length && (stack.at(-1).indent || 0) >= indent) stack.pop();

			if (stack.length) {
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

			if (!is_spacer(node)) stack.push(node);
		});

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
	// collapsing is done here, so the stock tree must not draw its own arrows; it stays
	// on the report afterwards because Export offers "Include indentation" only for a tree
	const tree_report = report.tree_report;
	report.tree_report = false;
	report._template_rendering = true;
	try { report.render_datatable(); }
	finally {
		report._template_rendering = false;
		report.tree_report = tree_report;
	}
}
