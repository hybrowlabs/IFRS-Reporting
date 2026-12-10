import frappe
from frappe.utils import flt, getdate


def get_stock_balance_values(filters, periods, balance="closing"):
	"""Stock-ledger value per report period, shown as a display row only.

	Opening = entries posted before the period start, plus "Opening Stock"
	reconciliations and opening Stock Entries posted up to the period end.
	Closing = all entries posted up to the period end.
	"""
	if isinstance(filters, str):
		filters = frappe.parse_json(filters)
	if isinstance(periods, str):
		periods = frappe.parse_json(periods)

	company = filters.get("company")
	values = []
	for period in periods:
		to_date = getdate(period.get("to_date"))
		params = {"company": company, "to_date": to_date}

		if balance == "opening":
			params["from_date"] = getdate(period.get("from_date"))
			condition = """posting_date < %(from_date)s
				or (voucher_type = 'Stock Reconciliation' and voucher_no in (
					select name from `tabStock Reconciliation`
					where docstatus = 1 and purpose = 'Opening Stock' and posting_date <= %(to_date)s))
				or (voucher_type = 'Stock Entry' and voucher_no in (
					select name from `tabStock Entry`
					where docstatus = 1 and is_opening = 'Yes' and posting_date <= %(to_date)s))"""
		else:
			condition = "posting_date <= %(to_date)s"

		value = frappe.db.sql(
			f"""
			select sum(stock_value_difference)
			from `tabStock Ledger Entry`
			where is_cancelled = 0 and company = %(company)s and ({condition})
			""",
			params,
		)[0][0]
		values.append(flt(value))
	return values


@frappe.whitelist()
def get_opening_stock_values(filters, periods, row=None):
	return get_stock_balance_values(filters, periods, "opening")


@frappe.whitelist()
def get_closing_stock_values(filters, periods, row=None):
	return get_stock_balance_values(filters, periods, "closing")
