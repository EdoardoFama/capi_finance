import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useAuth } from './context';
import Layout from './components/Layout';
import ErrorBoundary from './components/ErrorBoundary';
import { Spinner } from './components/ui';

const Login = lazy(() => import('./pages/Login'));
const Home = lazy(() => import('./pages/Home'));
const Budget = lazy(() => import('./pages/Budget'));
const CalendarPage = lazy(() => import('./pages/Calendar'));
const Expenses = lazy(() => import('./pages/Expenses'));
const CreditCard = lazy(() => import('./pages/CreditCard'));
const History = lazy(() => import('./pages/History'));
const Investments = lazy(() => import('./pages/Investments'));
const Admin = lazy(() => import('./pages/Admin'));

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <Spinner />
    </div>
  );
}

export default function App() {
  const { user } = useAuth();
  if (!user) {
    return (
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Login />
        </Suspense>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="orcamento" element={<Budget />} />
            <Route path="calendario" element={<CalendarPage />} />
            <Route path="lancar" element={<Expenses />} />
            <Route path="cartao" element={<CreditCard />} />
            <Route path="extrato" element={<History />} />
            <Route path="investimentos" element={<Investments />} />
            {user.is_admin && <Route path="admin" element={<Admin />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}

