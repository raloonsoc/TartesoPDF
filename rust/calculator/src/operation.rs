macro_rules! operations {
    ($($name:ident),+ $(,)?) => {
        #[repr(u16)]
        #[derive(Clone, Copy, PartialEq)]
        pub enum Operation {
            $($name),+
        }

        impl Operation {
            pub fn from_code(code: u16) -> Option<Self> {
                const ALL: &[Operation] = &[$(Operation::$name),+];
                ALL.get(code as usize).copied()
            }
        }
    };
}

operations![
    Move, Finite, Select, JumpIfNone, JumpIfAll, Add, Sub, Mul, Div, Neg, Abs, Floor, Ceiling,
    Truncate, Round, Sqrt, ToInteger, Idiv, Mod, And, Or, Xor, WideAnd, WideOr, WideXor, Not,
    Negate, Shift, Eq, Ne, Lt, Le, Sin, Cos, Ln, Log, Exp, Atan, NaturalAnd, NaturalOr, NaturalXor,
    NaturalMod,
];
