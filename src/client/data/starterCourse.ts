export const STARTER_COURSE_NAME = 'Starter Repertoire: Italian & Tactics';

export const STARTER_COURSE_PGN = `[Event "Italian Game: Giuoco Piano Mainline"]
[White "Starter Repertoire"]
[Black "1...e5"]
[Result "*"]

{ The Italian Game aims for rapid development, central control with c3-d4, and pressure on f7. }
1. e4 e5 2. Nf3 Nc6 3. Bc4 { [%cal Gc4f7] Target the f7 weakness right away. } Bc5 4. c3 { Prepare d2-d4 with tempo on the bishop. } Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 10. Qb3 { [%cal Gb3b7,Gb3d5] Put immediate pressure on b7 and d5. } Nce7 11. O-O O-O *

[Event "Italian Game: Two Knights Fried Liver / Knight Attack"]
[White "Starter Repertoire"]
[Black "1...e5"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 { [%cal Gg5f7,Gc4f7] Direct attack on f7! } d5 5. exd5 Na5 (5... Nxd5 { The classic blunder allowing the Fried Liver! } 6. Nxf7 Kxf7 7. Qf3+ { [%cal Gf3d5,Gf3f7] Double attack on king and knight. } Ke6 8. Nc3) 6. Bb5+ c6 7. dxc6 bxc6 8. Be2 h6 9. Nf3 e4 10. Ne5 *

[Event "Exercise: Tactical Fork"]
[SetUp "1"]
[FEN "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4"]
[Result "*"]

{ Exercise: Find the active tactical thrust attacking f7 and d5. }
4. Ng5 { [%cal Gg5f7,Gc4f7] } d5 5. exd5 Na5 *
`;
