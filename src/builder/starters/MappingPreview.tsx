import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Plug } from "lucide-react";
import { text } from "@/lib/map";
import { DATA, MAPPING } from "@/map-config";

export function MappingPreview() {
  const rows = DATA[MAPPING.source] ?? [];
  if (!rows.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Plug />
          </EmptyMedia>
          <EmptyTitle>No rows to preview</EmptyTitle>
          <EmptyDescription>The connected map has no rows for this object yet.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Project</TableHead>
            <TableHead>Issue type</TableHead>
            <TableHead>Summary</TableHead>
            <TableHead>Description</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow key={index}>
              <TableCell>
                <Badge variant="secondary">SUP</Badge>
              </TableCell>
              <TableCell>Task</TableCell>
              <TableCell className="max-w-64 truncate">{text(row, MAPPING.subjectField)}</TableCell>
              <TableCell className="max-w-72 truncate text-muted-foreground">
                {text(row, MAPPING.keyField)} - {text(row, MAPPING.accountField)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
