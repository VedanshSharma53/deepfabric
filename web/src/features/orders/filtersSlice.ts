import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { OrderFilters } from '../../api/types';

/**
 * The order list's filters, sort and page. Kept in Redux (not inside the page component)
 * so they survive going to an order's detail page and coming back.
 */
const initialState: OrderFilters = {
  q: '',
  status: '',
  priority: '',
  exceptionType: '',
  from: '',
  to: '',
  sort: 'risk',
  page: 1,
};

const filtersSlice = createSlice({
  name: 'orderFilters',
  initialState,
  reducers: {
    // Changing any filter jumps back to page 1.
    setFilter(state, action: PayloadAction<Partial<Omit<OrderFilters, 'page'>>>) {
      Object.assign(state, action.payload, { page: 1 });
    },
    setPage(state, action: PayloadAction<number>) {
      state.page = action.payload;
    },
    resetFilters() {
      return initialState;
    },
  },
});

export const { setFilter, setPage, resetFilters } = filtersSlice.actions;
export default filtersSlice.reducer;
