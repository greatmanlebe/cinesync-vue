import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://owwfiehydpyriyxqaeud.supabase.co'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_Gza5Ov8K-DVCLcvcsadMmA_D7BkP0oP'

export const supabase = createClient(supabaseUrl, supabaseAnonKey)
