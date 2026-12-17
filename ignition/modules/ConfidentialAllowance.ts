import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

// BSC testnet (chain 97) addresses published by Zama:
// - cUSDCMock (confidential token): 0xbD875FBC6048461f703691793049Da082CeF9e78
// - USDCMock (underlying):          0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC
const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';

export default buildModule('ConfidentialAllowanceModule', (m) => {
  const token = m.getParameter('token', CUSDC_MOCK);

  const vault = m.contract('ConfidentialAllowance', [token]);

  return { vault };
});
