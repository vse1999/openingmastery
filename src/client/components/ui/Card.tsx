import { Panel, type PanelPadding, type PanelProps } from './Panel';

export type CardPadding = PanelPadding;

export interface CardProps extends Omit<PanelProps, 'emphasis'> {
  padding?: CardPadding;
}

/**
 * Legacy compatibility alias over Panel (emphasis="default").
 * Prefer Panel, Section, StatBand, or DataList for new code.
 */
export function Card({ padding = 'none', ...props }: CardProps) {
  return <Panel emphasis="default" padding={padding} {...props} />;
}
