import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AssistantPage } from './pages/AssistantPage';
import { LocationDetailPage, SkuDetailPage } from './pages/CatalogDetailPages';
import { CatalogPage } from './pages/CatalogPage';
import { ExceptionsPage } from './pages/ExceptionsPage';
import { NewOrderPage } from './pages/NewOrderPage';
import { OrderDetailPage } from './pages/OrderDetailPage';
import { OrdersPage } from './pages/OrdersPage';
import { SupplyPage } from './pages/SupplyPage';

/** URL → page. Every page renders inside Layout (top bar + user switcher). */
export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Navigate to="/orders" replace />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/new" element={<NewOrderPage />} />
        <Route path="/orders/:id" element={<OrderDetailPage />} />
        <Route path="/exceptions" element={<ExceptionsPage />} />
        <Route path="/supply" element={<SupplyPage />} />
        <Route path="/catalog" element={<CatalogPage />} />
        <Route path="/catalog/skus/:id" element={<SkuDetailPage />} />
        <Route path="/catalog/locations/:id" element={<LocationDetailPage />} />
        <Route path="/assistant" element={<AssistantPage />} />
        <Route path="*" element={<Navigate to="/orders" replace />} />
      </Route>
    </Routes>
  );
}
