import React from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  return (
    <main>
      <h1>SmartSchedule</h1>
      <p>Khung Web cho đăng nhập, danh sách phòng và hội thoại.</p>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
