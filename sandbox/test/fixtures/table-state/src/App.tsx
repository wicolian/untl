import { useEffect, useState } from "react";
import { call, readTable, useTable, type UntlRow } from "@/lib/untl";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";

type Signup = UntlRow & { name: string };

export default function App() {
  const { rows } = useTable<Signup>("signups");
  const [list, setList] = useState<Signup[]>([]);
  useEffect(() => setList(rows), [rows]);
  return <>
    <button onClick={() => readTable<Signup>("signups").then(setList)}>Refresh</button>
    <button onClick={() => call<Signup[]>("sort").then(setList)}>Sort</button>
    <Table><TableBody>{list.map(row =>
      <TableRow key={row.id}><TableCell>{row.name}</TableCell></TableRow>
    )}</TableBody></Table>
  </>;
}
