import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

/**
 * Who is using the app (the auth stub, D10). Not server data, so it lives in a normal slice.
 * Saved in localStorage so a page refresh keeps you logged in as the same person.
 */
const saved = Number(localStorage.getItem('userId'));
const initialState: { userId: number | null } = { userId: saved > 0 ? saved : null };

const sessionSlice = createSlice({
  name: 'session',
  initialState,
  reducers: {
    setUser(state, action: PayloadAction<number>) {
      state.userId = action.payload;
      localStorage.setItem('userId', String(action.payload));
    },
  },
});

export const { setUser } = sessionSlice.actions;
export default sessionSlice.reducer;
