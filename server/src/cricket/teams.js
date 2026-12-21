// Fictional teams and players. Fictional on purpose: the AI must only know what our
// data says about them, so there is no real-world career record it could "remember".
export const TEAMS = {
  'Mumbai Monsoons': {
    short: 'MUM',
    batting: ['Arjun Rao', 'Kabir Mehta', 'Rohan Desai', 'Vikram Shetty', 'Aditya Kulkarni', 'Siddharth Nair',
      'Farhan Shaikh', 'Pranav Joshi', 'Imran Qureshi', 'Tejas Pawar', 'Nikhil Bhosale'],
    bowlers: ['Nikhil Bhosale', 'Tejas Pawar', 'Imran Qureshi', 'Pranav Joshi', 'Farhan Shaikh'],
  },
  'Chennai Cyclones': {
    short: 'CHE',
    batting: ['Karthik Iyer', 'Suresh Raman', 'Dinesh Pillai', 'Ashwin Murali', 'Varun Krishnan', 'Harish Babu',
      'Gautham Selvan', 'Manoj Kumar', 'Bala Subramani', 'Ravi Shankar', 'Lokesh Natarajan'],
    bowlers: ['Lokesh Natarajan', 'Ravi Shankar', 'Bala Subramani', 'Manoj Kumar', 'Gautham Selvan'],
  },
};

export const DEMO_MATCH = {
  id: 'demo',
  title: 'Mumbai Monsoons vs Chennai Cyclones (always live)',
  teamA: 'Mumbai Monsoons',
  teamB: 'Chennai Cyclones',
};
