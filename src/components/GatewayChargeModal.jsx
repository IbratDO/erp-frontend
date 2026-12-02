import React from 'react';

import ClickChargeModal from './ClickChargeModal';
import TerminalChargeModal from './TerminalChargeModal';

/**
 * The payment window for whichever provider the cashier pressed.
 *
 * Click and Payme scan a code off the customer's phone; Humo takes a card on the terminal. Two
 * different windows, chosen here rather than inside either: switching inside one component would
 * change how many hooks it runs when the cashier moves from one provider to another, which React
 * does not allow. As two components, React simply swaps one for the other.
 *
 * `kind` comes from `useGatewayMethods`, which knows which providers are terminals.
 */
const GatewayChargeModal = ({ kind = 'scan', ...props }) => (
  kind === 'terminal' ? <TerminalChargeModal {...props} /> : <ClickChargeModal {...props} />
);

export default GatewayChargeModal;
