import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Account, Address, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { authEntriesOf, sponsorAuthRefusal } from "../src/index.ts";

const sponsor = Keypair.random().publicKey();
const wallet = "CCMKDKC42RLABUBODL4UXG4ARM2XALQI7RV2WC2RIKM4T5BYJJURQUQA";

// vault.pay(invoice, from, amount): the call the audit used to make the sponsor pay.
const args = new xdr.InvokeContractArgs({
  contractAddress: Address.fromString(wallet).toScAddress(),
  functionName: "pay",
  args: [nativeToScVal(1001n, { type: "u64" })],
});
const invocation = new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(args),
  subInvocations: [],
});

const sourceEntry = () =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation,
  });

const addressEntry = (who: string) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(who).toScAddress(),
        nonce: 7n,
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: invocation,
  });

test("refuses an entry the sponsor's envelope signature would authorize", () => {
  assert.match(sponsorAuthRefusal([sourceEntry()], sponsor) ?? "", /does not sign/);
});

test("refuses an entry that makes the sponsor a party", () => {
  assert.match(sponsorAuthRefusal([addressEntry(sponsor)], sponsor) ?? "", /own account/);
});

// A real entry from the passkey sign-up on 17 Dec 2026: the smart account's
// create_vault authorization, sent with the newer address-V2 credentials.
const passkeyEntry = () =>
  xdr.SorobanAuthorizationEntry.fromXDR(readFileSync(new URL("./fixtures/create_vault_auth.txt", import.meta.url), "utf8").trim(), "base64");

test("lets a passkey wallet's address-V2 entry through", () => {
  assert.equal(passkeyEntry().credentials.type, "sorobanCredentialsAddressV2");
  assert.equal(sponsorAuthRefusal([passkeyEntry()], sponsor), null);
});

test("lets the wallet's own signed entries through", () => {
  assert.equal(sponsorAuthRefusal([addressEntry(wallet), addressEntry(Keypair.random().publicKey())], sponsor), null);
  assert.equal(sponsorAuthRefusal([], sponsor), null);
});

test("finds the entries in an assembled transaction", () => {
  const tx = new TransactionBuilder(new Account(sponsor, "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(args),
        auth: [addressEntry(wallet), sourceEntry()],
      }),
    )
    .setTimeout(60)
    .build();
  const entries = authEntriesOf(tx);
  assert.equal(entries.length, 2);
  assert.notEqual(sponsorAuthRefusal(entries, sponsor), null);
});
