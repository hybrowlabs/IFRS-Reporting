frappe.provide("ifrs_reporting");

ifrs_reporting.after_template_render = function () {
	const report = frappe.query_report;
	if (!report.get_filter_value("report_template")) {
		remove_expand_collapse_buttons(report);
		return;
	}
	if (!report._template_rendering && report._template_display_data !== report.data) {
		report._template_source = drop_restated_account_trees(report.data);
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

function collect_expandable_keys(source) {
	const keys = new Set();
	function visit(nodes, key) {
		if (!nodes?.length) return;
		keys.add(key);
		nodes.forEach((node) => visit(node.children, `${key}/${node.account}`));
	}
	source.forEach((row, index) => {
		if (row.segment_values) {
			Object.entries(row.segment_values).forEach(([segment, values]) =>
				visit(values.account_tree, `${segment}:${index}`));
		} else {
			visit(row.account_tree, `:${index}`);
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
			for (const node of values.account_tree || []) {
				append({ ...node.values, account: node.account, account_name: node.account_name,
					total: report.get_filter_value("accumulated_values") === 0
						? Object.values(node.values).reduce((sum, value) => sum + value, 0) : 0,
					currency: values.currency, is_detail: true, italic: true,
					period_start_date: values.period_start_date, period_end_date: values.period_end_date,
					account_tree: node.children }, `${key}/${node.account}`, indent + 1);
			}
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
