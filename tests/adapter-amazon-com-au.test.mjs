// Il Conto extension: the Amazon.com.au adapter (adapters/amazon-com-au, ADR-1004), Amazon's
// one code for every store (tests/helpers/amazon-store.mjs), on its synthetic pages.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapter } from './helpers/harness-x4.mjs';
import { pathsSuite, storeSuite } from './helpers/amazon-store.mjs';

const store = adapter('amazon-com-au');

pathsSuite(store, adapter('amazon-ca'));

storeSuite(store, {
  currency: 'AUD',
  merchant: 'Amazon.com.au',
  receipts: [
    {
      "lines": [
        [
          "item",
          "Example Phone Stand",
          "13.63"
        ]
      ],
      "taxes": [
        "1.36"
      ],
      "total": "14.99",
      "charged": "9.99",
      "tenders": [
        "5.00"
      ]
    },
    {
      "lines": [
        [
          "item",
          "Synthetic Water Bottle 1 L",
          "36.28"
        ],
        [
          "item",
          "Example Tea Towels, 3 Pack",
          "11.36"
        ],
        [
          "fee",
          "Delivery",
          "5.45"
        ]
      ],
      "taxes": [
        "5.31"
      ],
      "total": "58.40",
      "charged": "52.40",
      "tenders": [
        "6.00"
      ]
    }
  ],
  // Its synthetic site has no product pages: every item without a department.
  logs: ["Amazon.com.au: Your Payments lists no charges for this period", "Amazon.com.au: 3 product pages showed no department: their items have none", "Amazon.com.au: 2 orders' items, at the prices their page shows, don't make the order's own item subtotal (today's prices, another country's tax, or before tax): their lines share that subtotal, without a unit price", "Amazon.com.au: 1 orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction"],
});
