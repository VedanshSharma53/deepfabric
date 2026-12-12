import { configureStore } from '@reduxjs/toolkit';
import { api } from '../api/api';
import filtersReducer from '../features/orders/filtersSlice';
import sessionReducer from '../features/session/sessionSlice';

/**
 * Two kinds of state:
 *  - SERVER data (orders, stock, receipts, exceptions) → RTK Query (`api`), cached and refetched for us.
 *  - UI state that several pages share (who is logged in, the order list filters) → normal slices.
 */
export const store = configureStore({
  reducer: {
    [api.reducerPath]: api.reducer,
    session: sessionReducer,
    orderFilters: filtersReducer,
  },
  // RTK Query's middleware handles caching, refetching and cache expiry.
  middleware: (getDefault) => getDefault().concat(api.middleware),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
