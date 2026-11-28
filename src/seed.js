// Starter categories, seeded once when a household is created (see seedStarterCategories
// in src/db.js). Members can add, rename and archive them afterwards.

const expense = (name, icon, color, subs) => ({
  category: { name, icon, color, kind: 'expense', archived: false },
  subs,
});

/** @returns {{category: {name: string, icon: string, color: string, kind: 'expense'|'income'|'transfer', archived: boolean}, subs: string[]}[]} */
export function starterCategories() {
  return [
    expense('Food', '🍽️', '#e8743b', ['Zomato', 'Swiggy', 'Zepto', 'Restaurants', 'Snacks']),
    expense('Grocery', '🛒', '#2e9e5b', ['Vegetables', 'Fruits', 'Milk', 'Staples']),
    expense('Bike', '🏍️', '#3b6fe8', ['Fuel', 'Servicing', 'Insurance', 'Parking']),
    expense('Transport', '🚌', '#6b5ce7', ['Auto', 'Cab', 'Metro', 'Bus']),
    expense('Bills', '💡', '#d4a017', ['Electricity', 'Internet', 'Mobile', 'Rent']),
    expense('Health', '💊', '#d6455d', ['Medicines', 'Doctor']),
    expense('Shopping', '🛍️', '#c2559f', ['Clothes', 'Electronics', 'Home']),
    expense('Entertainment', '🎬', '#1aa3b8', ['Movies', 'Subscriptions']),
    expense('Other', '🧾', '#7a7f87', []),
    {
      category: { name: 'Income', icon: '💰', color: '#1f8f4e', kind: 'income', archived: false },
      subs: ['Salary', 'Interest', 'Refund'],
    },
    {
      category: { name: 'Transfer', icon: '🔁', color: '#8a8f98', kind: 'transfer', archived: false },
      subs: [],
    },
  ];
}
