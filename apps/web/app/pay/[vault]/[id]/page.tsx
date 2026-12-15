import { PayClient } from "./PayClient";

export const metadata = { title: "Pay invoice | Inlet" };

export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ vault: string; id: string }>;
  searchParams: Promise<{ d?: string; via?: string }>;
}) {
  const { vault, id } = await params;
  const { d, via } = await searchParams;
  return <PayClient vault={vault} id={id} d={d ?? null} via={via === "address" ? "anywhere" : "here"} />;
}
