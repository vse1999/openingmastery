import type { MistakeTagId } from '../types';

export interface RemediationTemplate {
  tagId: MistakeTagId;
  title: string;
  lesson: string;
  checklist: string[];
}

export const COACH_REMEDIATION_TEMPLATES: Record<MistakeTagId, RemediationTemplate> = {
  // Tactical (8)
  hanging_piece: {
    tagId: 'hanging_piece',
    title: 'Hanging Pieces & Loose Defenders',
    lesson:
      'Before committing to a move, scan all undefended pieces on both sides and verify that every piece you move or leave behind remains adequately protected.',
    checklist: [
      'Count attackers vs. defenders on every loose piece before moving.',
      'Check whether your candidate move removes a defender from another piece.',
      'Recheck opponent checks and captures that win a tempo against an unprotected piece.',
    ],
  },
  fork: {
    tagId: 'fork',
    title: 'Double Attacks & Knight/Pawn Forks',
    lesson:
      'Forks arise when two valuable targets sit on the same knight jump, pawn advance, or queen/bishop alignment. Keep high-value pieces off vulnerable geometries.',
    checklist: [
      'Spot when your king, queen, or rooks share light/dark squares a knight jump apart.',
      'Check opponent pawn pushes that can attack two minor pieces simultaneously.',
      'Verify candidate moves do not step into a royal or queen-rook fork.',
    ],
  },
  pin: {
    tagId: 'pin',
    title: 'Absolute & Relative Pins',
    lesson:
      'A pinned piece cannot move without exposing a more valuable target behind it. Avoid aligning valuable pieces on open files or diagonals, and test whether defenders are actually free to recapture.',
    checklist: [
      'Confirm that a piece you rely on as a defender is not pinned to your king or queen.',
      'Break dangerous pins early with prophylaxis or counter-attacks rather than piling up passively.',
      'Look for ways to add pressure to an already-pinned enemy piece.',
    ],
  },
  skewer: {
    tagId: 'skewer',
    title: 'Line-Up & Skewer Tactics',
    lesson:
      'Skewers punish valuable pieces aligned in front of another piece along a file, rank, or diagonal. Keep your king and queen off shared sliding-piece lines.',
    checklist: [
      'Check long-range bishop, rook, and queen lines before placing heavy pieces.',
      'Beware of checks that force your king to step aside and expose a rook or queen.',
      'In endgames, keep rooks and kings off the same rank or file when enemy sliding pieces remain.',
    ],
  },
  discovered_attack: {
    tagId: 'discovered_attack',
    title: 'Discovered Attacks & Discovered Checks',
    lesson:
      'When an opponent piece masks a sliding attacker aimed at your king or queen, moving that masking piece creates a two-threat tempo. Neutralize masked batteries before pursuing side plans.',
    checklist: [
      'Identify any enemy bishop, rook, or queen X-raying your king or queen through another piece.',
      'Calculate where the masking piece can move with tempo or check.',
      'Step off X-ray lines early when tactical tension rises.',
    ],
  },
  back_rank_mate: {
    tagId: 'back_rank_mate',
    title: 'Back-Rank Vulnerability',
    lesson:
      'A castled king trapped behind unmoved pawns is vulnerable to sudden back-rank mates when rooks or queens leave the first rank. Create luft or keep a reliable defender.',
    checklist: [
      'Verify your king has an escape square before lifting rooks off the back rank.',
      'Check if an opponent rook or queen can invade with check if defenders are deflected.',
      'Avoid trading away the last back-rank defender without calculating forcing replies.',
    ],
  },
  mate_in_le_3: {
    tagId: 'mate_in_le_3',
    title: 'Short Forcing Mate Threats',
    lesson:
      'Short mating nets succeed when king-zone defenders are removed or checks force the king into a corner. Always calculate opponent checks first when your king shelter is compromised.',
    checklist: [
      'Calculate all opponent checks and forcing captures in your king sector.',
      'Never leave your king cut off on the edge without checking mating patterns.',
      'Prioritize king safety and defensive trades when opponent heavy pieces converge.',
    ],
  },
  trapped_piece: {
    tagId: 'trapped_piece',
    title: 'Trapped Pieces & Retreats',
    lesson:
      'Minor pieces and queens pushed deep into enemy territory often run out of safe retreat squares. Always verify at least one safe exit before grabbing space or pawns.',
    checklist: [
      'Check retreat squares before advancing a bishop, knight, or queen past the fourth rank.',
      'Avoid capturing poisoned flank pawns when enemy pawns can seal the exit.',
      'Keep escape routes open for active pieces in closed or semi-closed structures.',
    ],
  },

  // Structural (4)
  uncastled_king_open_center_after_10: {
    tagId: 'uncastled_king_open_center_after_10',
    title: 'King Left in Open Center',
    lesson:
      'Delaying castling past move 10 while central files are open invites decisive rook and queen attacks. Prioritize castling before launching flank operations.',
    checklist: [
      'Castle before opening central files or pushing flank pawns.',
      'If central tension is high, complete kingside or queenside safety first.',
      'Avoid greedy pawn grabs in the opening that cost castling rights or development tempi.',
    ],
  },
  isolated_pawn_created: {
    tagId: 'isolated_pawn_created',
    title: 'Isolated Pawn Creation',
    lesson:
      'Creating an isolated pawn without dynamic compensation leaves a permanent target on an open file and concedes the square directly in front of it as an outpost.',
    checklist: [
      'Check whether a recapture leaves a pawn with no neighboring pawn support.',
      'Only accept an isolated pawn if you gain clear piece activity or open-line initiative.',
      'Prefer recapturing toward the center or maintaining connected pawn chains when passive.',
    ],
  },
  doubled_pawns_created: {
    tagId: 'doubled_pawns_created',
    title: 'Uncompensated Doubled Pawns',
    lesson:
      'Doubled pawns reduce pawn-chain flexibility and create fixed targets when they lack open-file or bishop-pair compensation.',
    checklist: [
      'Evaluate whether allowing doubled pawns grants open files or central control in return.',
      'Avoid unnecessary exchanges that fracture your pawn structure before the endgame.',
      'Use doubled pawns dynamically to control key central squares if you accept them.',
    ],
  },
  passed_pawn_allowed: {
    tagId: 'passed_pawn_allowed',
    title: 'Conceding an Enemy Passed Pawn',
    lesson:
      'Allowing an opponent passed pawn — especially a connected or outside passer — ties down your pieces to blockade duty and decides endgames.',
    checklist: [
      'Check pawn-break trades to ensure you do not create an unstoppable enemy passer.',
      'Establish a firm blockade with a knight or king in front of any opponent passed pawn.',
      'Avoid trading into pawn endgames where an outside passed pawn decides the race.',
    ],
  },

  // Positional (5)
  king_shelter_degradation: {
    tagId: 'king_shelter_degradation',
    title: 'King Shelter Degradation',
    lesson:
      'Pushing pawns in front of your castled king or allowing structural holes weakens dark/light squares around the king and invites quiet positional pressure.',
    checklist: [
      'Keep the pawns in front of your castled king intact unless forced to create luft.',
      'Guard color complexes around your king when fianchetto or wing bishops are traded.',
      'Bring a minor piece back to cover weakened squares near the king.',
    ],
  },
  mobility_collapse: {
    tagId: 'mobility_collapse',
    title: 'Piece Mobility & Space Collapse',
    lesson:
      'Passive retreats and cramped pawn advances strip your pieces of squares. Maintain active piece coordination and contest key central breaks.',
    checklist: [
      'Identify your worst-placed piece and improve it before starting slow plans.',
      'Challenge cramped positions with timely pawn breaks rather than passive waiting moves.',
      'Avoid blocking your own bishops with unnecessary pawn advances.',
    ],
  },
  pawn_structure_damage: {
    tagId: 'pawn_structure_damage',
    title: 'Long-Term Pawn Structure Damage',
    lesson:
      'Quiet moves that create backward pawns, pawn islands, or chronic holes erode endgame resilience even when no immediate tactic appears.',
    checklist: [
      'Count pawn islands and backward pawns before committing to structural pawn moves.',
      'Protect weak color complexes and avoid leaving pawns fixed on the same color as your bishop.',
      'Plan pawn breaks that repair or activate your structure rather than locking it.',
    ],
  },
  outpost_conceded: {
    tagId: 'outpost_conceded',
    title: 'Conceding a Strong Outpost',
    lesson:
      'Pushing a pawn past a central square can leave a permanent hole that an enemy knight or bishop can occupy without ever being chased away by a pawn.',
    checklist: [
      'Check which squares lose pawn coverage before pushing a central or flank pawn.',
      'Keep a minor piece available to contest or trade off an intruder on an outpost.',
      'Avoid trading the only defender of a weakened central square.',
    ],
  },
  open_file_conceded: {
    tagId: 'open_file_conceded',
    title: 'Conceding an Open File',
    lesson:
      'Surrendering an open or half-open file lets opponent rooks infiltrate to the seventh or eighth rank. Contest open files promptly with your rooks.',
    checklist: [
      'Challenge open files with your rooks rather than abandoning them to the opponent.',
      'Cover entry squares on the second or seventh rank before vacating a file.',
      'Prepare exchanges on the contested file if you cannot hold it outright.',
    ],
  },

  // Fallback
  unclassified: {
    tagId: 'unclassified',
    title: 'General Calculation & Candidate Moves',
    lesson:
      'Even when a mistake does not fit a single tactical or structural motif, disciplined candidate-move selection and blunder checking prevent sharp evaluation drops.',
    checklist: [
      'List 2-3 candidate moves before calculating deeply.',
      'Perform a final checks-captures-threats scan before playing your chosen move.',
      'Compare the resulting pawn structure and king safety against your main alternative.',
    ],
  },
};

export function getRemediationTemplate(tagId: MistakeTagId): RemediationTemplate {
  return COACH_REMEDIATION_TEMPLATES[tagId];
}
