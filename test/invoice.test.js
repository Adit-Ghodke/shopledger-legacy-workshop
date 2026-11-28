var test = require('node:test');
var assert = require('node:assert/strict');

var invoice = require('../lib/invoice');
var orders = require('../lib/orders');
var pricing = require('../lib/pricing');
var reports = require('../lib/reports');

function billOrder(db, items, coupon) {
  var totals = pricing.computeTotals(items, coupon);
  return orders.add(db, {
    date: '17/11/2021',
    items: items,
    coupon: coupon,
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  });
}

test('invoice and ledger agree for an undiscounted 18% item', function () {
  var db = { orders: [], nextOrderId: 1001 };
  var order = billOrder(db, [
    { id: 1, name: 'Tea', sku: 'TEA-1', hsn: '0902', price: 50, qty: 2 }
  ]);
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 118);
  assert.deepEqual(figures, {
    subtotal: 100, discount: 0, tax: 18, cgst: 9, sgst: 9, total: 118,
    rows: [
      { name: 'Tea', sku: 'TEA-1', hsn: '0902', qty: 2, price: 50, gstPercent: 18, line: 100, lineTax: 18 }
    ]
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
  assert.equal(reports.getGstReconciliation(db).rows[0].matched, true);
});

test('invoice shows the same 5% and 12% HSN rates and amounts as checkout', function () {
  var db = { orders: [], nextOrderId: 1001 };
  var items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 100, qty: 1 }
  ];
  var billed = pricing.computeTotals(items);
  var order = billOrder(db, items);
  var figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(billed.lines.map(function (line) {
    return [line.gstPercent, line.tax];
  }), [[5, 5], [12, 12]]);
  assert.deepEqual([order.tax, billed.cgst, billed.sgst, order.total], [17, 8.5, 8.5, 217]);
  assert.deepEqual(figures.rows.map(function (row) {
    return [row.hsn, row.gstPercent, row.lineTax];
  }), [['1006', 5, 5], ['0405', 12, 12]]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [17, 8.5, 8.5, 217]);

  var html = invoice.render(order);
  assert.match(html, /<td class="r">5%<\/td><td class="r">₹5\.00<\/td>/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹17\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹217\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);

  assert.deepEqual(reports.getGstReconciliation(db), {
    totalChecked: 1,
    mismatchCount: 0,
    totalDelta: 0,
    rows: [{
      orderId: 1001, date: '17/11/2021', customer: 'Walk-in', coupon: '',
      ledgerSubtotal: 200, ledgerDiscount: 0, ledgerTax: 17, ledgerTotal: 217,
      invoiceDiscount: 0, invoiceTax: 17, invoiceTotal: 217, delta: 0, matched: true
    }]
  });
});

test('invoice uses the capped coupon and discounted taxable values from checkout', function () {
  var db = { orders: [], nextOrderId: 1001 };
  var order = billOrder(db, [
    { id: 1, name: 'Rice', hsn: '1006', price: 120, qty: 10 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 80, qty: 10 }
  ], 'SAVE10');
  var figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([order.subtotal, order.discount, order.tax, order.total], [2000, 150, 144.3, 1994.3]);
  assert.deepEqual([figures.subtotal, figures.discount, figures.tax, figures.total], [2000, 150, 144.3, 1994.3]);
  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [55.5, 88.8]);
  assert.equal(reports.getGstReconciliation(db).mismatchCount, 0);
});

test('invoice accepts a stored decimal GST rate with the same interpretation as checkout', function () {
  var items = [{ name: 'Rice', hsn: '1006', price: 100, qty: 1, gstRate: 0.05 }];
  var billed = pricing.computeTotals(items);
  var figures = invoice.computeInvoiceFigures({ items: items });

  assert.equal(billed.tax, 5);
  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.rows[0].lineTax, 5);
  assert.equal(figures.total, 105);
});

test('CURRENT BEHAVIOUR: tax-only discrepancies are flagged by reconciliation but not printed on the invoice', function () {
  var order = {
    id: 1001,
    date: '17/11/2021',
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 18,
    total: 105
  };
  var result = reports.getGstReconciliation({ orders: [order] });

  assert.equal(result.mismatchCount, 1);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].matched, false);
  assert.equal(result.rows[0].invoiceTax, 5);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice prints the amount and GST billed for an HSN-only rice order', function () {
  var db = { orders: [], nextOrderId: 1001 };
  var order = billOrder(db, [
    { id: 1, name: 'Rice', sku: 'R1', hsn: '1006', price: 100, qty: 1 }
  ]);
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 105);
  assert.equal(figures.total, order.total);
  assert.equal(figures.tax, order.tax);
  assert.deepEqual([figures.cgst, figures.sgst], [2.5, 2.5]);
  assert.match(invoice.render(order), /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹5\.00/);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});
